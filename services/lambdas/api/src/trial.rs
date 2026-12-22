//! The free trial: someone who signs up without a licence gets the whole app for `TRIAL_DAYS` days. It is kept as an
//! ordinary licence under the plan id `trial`, so everything that asks for a licence works during it and stops with it.
//! Once it has ended the account's saved work is shut too (`shut`) until they buy.
//!
//! It is written once, only where the account has no licence at all, so it can never restart or replace another one.

use account::{
    Access, Licence, LicenceStatus, Plan, Product, Seats, TRIAL_PLAN, Term, access, days_after,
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
    if store.licence(&caller.tenant_id).await?.is_none() {
        store
            .put_first_licence(&licence_for(&caller.tenant_id, &req.today))
            .await?;
    }
    Ok(())
}

/// Refuses a locked account (its trial is over, or its licence ended and the days to renew it have passed): the
/// projects, teams and evaluations wait for a licence. Nothing is deleted.
pub async fn shut<S: Store>(
    cfg: &Config,
    store: &S,
    caller: &Caller,
    req: &Req,
) -> Result<(), Resp> {
    if is_admin(cfg, caller) {
        return Ok(());
    }
    let lic = store.licence(&caller.tenant_id).await.map_err(internal)?;
    match access(lic.as_ref(), &req.today) {
        Access::Locked => Err(refused(
            402,
            "locked",
            "This account is locked until it has a licence. Buy or renew one on the Account page.",
        )),
        _ => Ok(()),
    }
}
