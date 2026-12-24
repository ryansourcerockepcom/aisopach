//! The admin panel's routes: prices, promo codes and subscribers. Only reached through `routes::route`, which
//! refuses every `/v1/admin/` path unless `is_admin` says yes.
//!
//! Promo codes are Stripe's own: each is a 100%-off coupon that repeats for N months, limited to the monthly licence
//! product, plus a customer-facing promotion code. The checkout shows Stripe's "Add promotion code" box, and with
//! nothing to pay it asks for no card. When the free months end Stripe asks for one; with none the subscription
//! lapses and the licence ends at the last paid-through day.

use account::{Plan, Product, Seats, Term};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::routes::{internal, refused, resp};
use crate::{Config, Payments, PromoSpec, Req, Resp, Store};

/// The Stripe product a plan sells under. Fixed, so a promo code can be limited to it.
pub fn stripe_product(plan_id: &str) -> String {
    format!("ais_licence_{plan_id}")
}

/// The PayZone-only plan (Ryan, 2026-12-21: a monthly PayZone plan plus the per-run charges). $29 a month is a
/// placeholder until he sets the price in the admin panel.
pub const PAYZONE_PLAN: &str = "payzone_monthly";

pub fn default_payzone_plan() -> Plan {
    Plan {
        id: PAYZONE_PLAN.into(),
        name: "AIsopach PayZone (monthly)".into(),
        price_cents: 2_900,
        term: Term::Monthly,
        seats: Seats::PerUser,
        starter_credit_micros: 0,
        product: Product::Payzone,
    }
}

/// Corestake on its own. It has no default price: it is on sale once the admin sets one.
pub const CORESTAKE_PLAN: &str = "corestake_monthly";

/// The module a plan sells, by its id: what a Stripe event names, whether or not the plan is still on sale.
pub fn module_of(plan_id: &str) -> Product {
    match plan_id {
        PAYZONE_PLAN => Product::Payzone,
        CORESTAKE_PLAN => Product::Corestake,
        _ => Product::Reserves,
    }
}

/// Ryan's prices (2026-12-19): $79 per user per month, $499 per user per year. Used until he saves others in the
/// admin panel or the configuration names its own.
pub fn default_plans() -> Vec<Plan> {
    vec![
        Plan {
            id: "monthly".into(),
            name: "AIsopach Forecast (monthly)".into(),
            price_cents: 7_900,
            term: Term::Monthly,
            seats: Seats::PerUser,
            starter_credit_micros: 0,
            product: Product::Reserves,
        },
        Plan {
            id: "annual".into(),
            name: "AIsopach Forecast (annual)".into(),
            price_cents: 49_900,
            term: Term::Annual,
            seats: Seats::PerUser,
            starter_credit_micros: 0,
            product: Product::Reserves,
        },
        default_payzone_plan(),
    ]
}

/// The plans on sale now: what the admin set in the app, else the configuration's `plans` (or its old `plan`), else
/// the default prices.
/// Prices saved before PayZone was sold on its own have no PayZone plan: it is added at its default price until the
/// admin saves one (a saved list that leaves it out on purpose holds a zero-price marker, see `plans_from`).
pub async fn plans_on_sale<S: Store>(cfg: &Config, store: &S) -> Result<Vec<Plan>, String> {
    let mut plans = if let Some(p) = store.site_plans().await? {
        p
    } else if !cfg.plans.is_empty() {
        cfg.plans.clone()
    } else if let Some(p) = &cfg.plan {
        vec![p.clone()]
    } else {
        return Ok(default_plans());
    };
    if !plans.iter().any(|p| p.id == PAYZONE_PLAN) {
        plans.push(default_payzone_plan());
    }
    plans.retain(|p| p.price_cents > 0);
    Ok(plans)
}

pub async fn route<S: Store + Sync, P: Payments + Sync>(
    cfg: &Config,
    store: &S,
    pay: &P,
    req: &Req,
    path: &str,
) -> Resp {
    match (req.method.as_str(), path) {
        ("GET", "/v1/admin/plans") => get_plans(cfg, store).await,
        ("POST", "/v1/admin/plans") => set_plans(store, req).await,
        // Before Stripe is set up there are no codes or subscribers to show, and none can be made.
        ("GET", "/v1/admin/promos") if !pay.ready() => {
            resp(200, json!({ "promos": [], "paymentsOff": true }))
        }
        ("GET", "/v1/admin/subscribers") if !pay.ready() => {
            resp(200, json!({ "subscribers": [], "paymentsOff": true }))
        }
        ("POST", p) if p.starts_with("/v1/admin/promos") && !pay.ready() => {
            crate::routes::payments_off()
        }
        ("GET", "/v1/admin/promos") => match pay.promos().await {
            Ok(p) => resp(200, json!({ "promos": p })),
            Err(e) => internal(e),
        },
        ("POST", "/v1/admin/promos") => create_promo(cfg, store, pay, req).await,
        ("POST", p) if p.starts_with("/v1/admin/promos/") => {
            set_promo_active(pay, req, &p["/v1/admin/promos/".len()..]).await
        }
        ("GET", "/v1/admin/subscribers") => match pay.subscribers().await {
            Ok(s) => resp(200, json!({ "subscribers": s })),
            Err(e) => internal(e),
        },
        _ => refused(404, "not_found", "No such route."),
    }
}

async fn get_plans<S: Store>(cfg: &Config, store: &S) -> Resp {
    let saved = match store.site_plans().await {
        Ok(p) => p,
        Err(e) => return internal(e),
    };
    let on_sale = match plans_on_sale(cfg, store).await {
        Ok(p) => p,
        Err(e) => return internal(e),
    };
    resp(
        200,
        json!({
            "plans": on_sale,
            "source": if saved.is_some() {
                "admin"
            } else if cfg.plans.is_empty() && cfg.plan.is_none() {
                "default"
            } else {
                "config"
            },
        }),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlanIn {
    id: String,
    #[serde(default)]
    name: Option<String>,
    /// None or 0: not on sale.
    #[serde(default)]
    price_cents: Option<i64>,
    #[serde(default)]
    seats: Option<Seats>,
    #[serde(default)]
    starter_credit_micros: Option<i64>,
}

#[derive(Deserialize)]
struct PlansIn {
    plans: Vec<PlanIn>,
}

/// The plans the admin asked for, checked: only `monthly`, `annual`, `payzone_monthly` and `corestake_monthly`, each once; a plan with no
/// price is left off sale (PayZone's is kept as a zero-price marker so `plans_on_sale` does not add the default back).
pub fn plans_from(input: &Value) -> Result<Vec<Plan>, String> {
    let PlansIn { plans } = serde_json::from_value(input.clone())
        .map_err(|_| "Send the plans with their prices.".to_string())?;
    let mut out: Vec<Plan> = Vec::new();
    for p in plans {
        let (term, default_name, product) = match p.id.as_str() {
            "monthly" => (
                Term::Monthly,
                "AIsopach Forecast (monthly)",
                Product::Reserves,
            ),
            "annual" => (
                Term::Annual,
                "AIsopach Forecast (annual)",
                Product::Reserves,
            ),
            PAYZONE_PLAN => (
                Term::Monthly,
                "AIsopach PayZone (monthly)",
                Product::Payzone,
            ),
            CORESTAKE_PLAN => (
                Term::Monthly,
                "AIsopach Corestake (monthly)",
                Product::Corestake,
            ),
            _ => {
                return Err(
                    "Plans are monthly, annual, PayZone monthly or Corestake monthly.".into(),
                );
            }
        };
        if out.iter().any(|x| x.id == p.id) {
            return Err(format!("The {} plan is listed twice.", p.id));
        }
        let price = p.price_cents.unwrap_or(0);
        if price < 0 {
            return Err("A price cannot be negative.".into());
        }
        if price > 10_000_000 {
            return Err("A price above $100,000 looks like a typo.".into());
        }
        if price == 0 {
            if product == Product::Payzone {
                out.push(Plan {
                    id: p.id,
                    name: default_name.into(),
                    price_cents: 0,
                    term,
                    seats: Seats::PerUser,
                    starter_credit_micros: 0,
                    product,
                });
            }
            continue;
        }
        let name = p
            .name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| default_name.to_string());
        if name.chars().count() > 80 {
            return Err("Keep a plan's name under 80 characters.".into());
        }
        let plan = Plan {
            id: p.id,
            name,
            price_cents: price,
            term,
            seats: p.seats.unwrap_or(Seats::PerUser),
            starter_credit_micros: p.starter_credit_micros.unwrap_or(0),
            product,
        };
        plan.validate().map_err(|r| r.message)?;
        out.push(plan);
    }
    // Monthly first, so the app lists them in a steady order.
    out.sort_by_key(|p| match p.id.as_str() {
        "monthly" => 0,
        "annual" => 1,
        PAYZONE_PLAN => 2,
        _ => 3,
    });
    Ok(out)
}

async fn set_plans<S: Store>(store: &S, req: &Req) -> Resp {
    let Ok(v) = serde_json::from_slice::<Value>(&req.body) else {
        return refused(400, "bad_request", "Send the plans with their prices.");
    };
    let plans = match plans_from(&v) {
        Ok(p) => p,
        Err(m) => return refused(400, "bad_plans", &m),
    };
    match store.put_site_plans(&plans).await {
        Ok(()) => resp(200, json!({ "plans": plans, "source": "admin" })),
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromoIn {
    pub code: String,
    pub months: u32,
    #[serde(default)]
    pub max_redemptions: Option<u32>,
    /// YYYY-MM-DD, the last day the code works.
    #[serde(default)]
    pub expires_on: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

/// Unix seconds at the end of a YYYY-MM-DD day (UTC).
fn end_of_day(day: &str) -> Option<i64> {
    let fmt = time::macros::format_description!("[year]-[month]-[day]");
    let d = time::Date::parse(day, fmt).ok()?;
    Some(d.midnight().assume_utc().unix_timestamp() + 86_399)
}

/// A promo code request, checked. The code is upper-cased; Stripe matches codes without regard to case.
pub fn promo_spec(p: PromoIn, today: &str, monthly: &Plan) -> Result<PromoSpec, String> {
    let code = p.code.trim().to_ascii_uppercase();
    if !(3..=40).contains(&code.len())
        || !code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("A code is 3 to 40 letters, digits, dashes or underscores.".into());
    }
    if !(1..=24).contains(&p.months) {
        return Err("Give between 1 and 24 free months.".into());
    }
    if let Some(m) = p.max_redemptions
        && !(1..=100_000).contains(&m)
    {
        return Err("Uses must be between 1 and 100,000, or left blank for no limit.".into());
    }
    let expires_at = match p.expires_on.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(day) => {
            let at = end_of_day(day).ok_or("The end date must be YYYY-MM-DD.")?;
            if day < today {
                return Err("The end date has already passed.".into());
            }
            Some(at)
        }
    };
    let note = p.note.unwrap_or_default().trim().to_string();
    if note.chars().count() > 200 {
        return Err("Keep the note under 200 characters.".into());
    }
    Ok(PromoSpec {
        code,
        months: p.months,
        max_redemptions: p.max_redemptions,
        expires_at,
        note,
        products: vec![(stripe_product(&monthly.id), monthly.name.clone())],
    })
}

async fn create_promo<S: Store, P: Payments>(cfg: &Config, store: &S, pay: &P, req: &Req) -> Resp {
    let Ok(p) = serde_json::from_slice::<PromoIn>(&req.body) else {
        return refused(
            400,
            "bad_request",
            "Send the code and how many free months.",
        );
    };
    let plans = match plans_on_sale(cfg, store).await {
        Ok(p) => p,
        Err(e) => return internal(e),
    };
    let Some(monthly) = plans.iter().find(|p| p.id == "monthly") else {
        return refused(
            409,
            "no_monthly_plan",
            "Set a monthly price first: free months apply to the monthly plan.",
        );
    };
    let spec = match promo_spec(p, &req.today, monthly) {
        Ok(s) => s,
        Err(m) => return refused(400, "bad_promo", &m),
    };
    match pay.create_promo(&spec).await {
        Ok(promo) => resp(200, json!({ "promo": promo })),
        // Stripe's own words (a taken code, say) help the admin more than "something went wrong".
        Err(e) if e.starts_with("stripe said: ") => {
            refused(409, "stripe_refused", &e["stripe said: ".len()..])
        }
        Err(e) => internal(e),
    }
}

#[derive(Deserialize)]
struct ActiveIn {
    active: bool,
}

async fn set_promo_active<P: Payments>(pay: &P, req: &Req, id: &str) -> Resp {
    if !id.starts_with("promo_") || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return refused(404, "not_found", "No such promo code.");
    }
    let Ok(a) = serde_json::from_slice::<ActiveIn>(&req.body) else {
        return refused(400, "bad_request", "Say whether the code is on or off.");
    };
    match pay.set_promo_active(id, a.active).await {
        Ok(promo) => resp(200, json!({ "promo": promo })),
        Err(e) => internal(e),
    }
}
