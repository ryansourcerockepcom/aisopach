//! The free trial: someone who signs up without a licence gets every module for `TRIAL_DAYS` days. It is kept as an
//! ordinary licence under the plan id `trial`, so everything that asks for a licence works during it and stops with it.
//! Once it has ended the account's saved work is shut too (`shut`) until they buy.
//!
//! It is written once, only where the account has no licence at all, so it can never restart or replace another one.

use account::{
    Access, Licence, LicenceStatus, Plan, Product, Seats, TRIAL_PLAN, Term, days_after,
    module_access,
};

use crate::routes::{internal, refused};
use crate::{Caller, Config, Req, Resp, Store, is_admin};

/// Full days after the day it starts, so nobody gets less than 14 days whatever their time zone.
pub const TRIAL_DAYS: u32 = 14;

fn licence_for(tenant: &str, today: &str) -> Licence {
    Licence {
        tenant_id: tenant.to_string(),
        plan: Plan {
            id: TRIAL_PLAN.into(),
            name: "Free trial".into(),
            price_cents: 0,
            term: Term::OneTime,
            // A company trying it together is one trial, whoever comes first.
            seats: Seats::PerCompany,
            starter_credit_micros: 0,
            product: Product::Reserves,
        },
        status: LicenceStatus::Active,
        starts: today.to_string(),
        paid_through: Some(days_after(today, TRIAL_DAYS)),
        seats: 1,
    }
}

/// Starts the trial for an account that has never had a licence.
pub async fn start<S: Store>(store: &S, caller: &Caller, req: &Req) -> Result<(), String> {
    if store.licences_of(&caller.tenant_id).await?.is_empty() {
        store
            .put_first_licence(&licence_for(&caller.tenant_id, &req.today))
            .await?;
    }
    Ok(())
}

/// Writes a licence for one module. A trial from before modules is kept under the name Forecast's licence now has: it is
/// moved aside first, so it still opens the other modules for the days it has left.
pub async fn give<S: Store>(store: &S, had: &[Licence], new: &Licence) -> Result<(), String> {
    if let Some(t) = had.iter().find(|l| l.is_trial()) {
        store.put_licence(t).await?;
    }
    store.put_licence(new).await
}

/// Refuses a module that is locked for this account (it never had it, its trial is over, or its licence ended and the
/// days to renew it have passed): the work saved there waits for a licence. Nothing is deleted.
pub async fn shut<S: Store>(
    cfg: &Config,
    store: &S,
    caller: &Caller,
    req: &Req,
    module: Product,
) -> Result<(), Resp> {
    if is_admin(cfg, caller) {
        return Ok(());
    }
    let lics = store
        .licences_of(&caller.tenant_id)
        .await
        .map_err(internal)?;
    match module_access(&lics, &req.today, module) {
        Access::Locked => Err(refused(
            402,
            "locked",
            &format!(
                "{} is locked on this account until it has a licence for it. Buy or renew one on the Account page.",
                module.name()
            ),
        )),
        _ => Ok(()),
    }
}
