use super::*;

fn plan(term: Term, seats: Seats) -> Plan {
    // Test values only. Real prices come from configuration.
    Plan {
        id: "standard".into(),
        name: "AIsopach Forecast".into(),
        price_cents: 19_900,
        term,
        seats,
        starter_credit_micros: 5_000_000,
        product: Product::Reserves,
    }
}

#[test]
fn terms_end_the_day_before_the_anniversary_clamped_to_month_end() {
    assert_eq!(term_end("2026-03-15", 12), "2027-03-14");
    assert_eq!(term_end("2026-01-31", 1), "2026-02-27");
    assert_eq!(term_end("2028-01-31", 1), "2028-02-28");
    assert_eq!(term_end("2026-12-01", 1), "2026-12-31");
    assert_eq!(term_end("2026-12-17", 1), "2027-01-16");
}

#[test]
fn each_licence_model_gates_access_its_own_way() {
    let once =
        licence_from_checkout("t1", &plan(Term::OneTime, Seats::PerUser), "2026-12-17", 2).unwrap();
    assert_eq!(once.paid_through, None);
    assert!(entitled(Some(&once), "2040-01-01", 2).is_ok());
    assert_eq!(
        entitled(Some(&once), "2027-01-01", 3).unwrap_err().code,
        "seats_exceeded"
    );
    assert_eq!(
        entitled(Some(&once), "2026-12-16", 1).unwrap_err().code,
        "licence_not_started"
    );

    let year = licence_from_checkout(
        "t2",
        &plan(Term::Annual, Seats::PerCompany),
        "2026-12-17",
        0,
    )
    .unwrap();
    assert_eq!(year.seats, 1);
    assert_eq!(year.paid_through.as_deref(), Some("2027-12-16"));
    assert!(
        entitled(Some(&year), "2027-12-16", 40).is_ok(),
        "per company covers every user"
    );
    assert_eq!(
        entitled(Some(&year), "2027-12-19", 1).unwrap_err().code,
        "licence_expired"
    );

    let month =
        licence_from_checkout("t3", &plan(Term::Monthly, Seats::PerUser), "2026-12-17", 1).unwrap();
    assert_eq!(month.paid_through.as_deref(), Some("2027-01-16"));
    assert_eq!(
        entitled(None, "2026-12-17", 1).unwrap_err().code,
        "no_licence"
    );
    assert_eq!(
        licence_from_checkout("t", &plan(Term::Monthly, Seats::PerUser), "2026-12-17", 0)
            .unwrap_err()
            .code,
        "no_seats"
    );
}

#[test]
fn renewals_extend_from_the_old_end_and_a_lapse_restarts_from_payment() {
    let year =
        licence_from_checkout("t", &plan(Term::Annual, Seats::PerUser), "2026-12-17", 1).unwrap();
    let early = renew(&year, "2027-12-01").unwrap();
    assert_eq!(early.paid_through.as_deref(), Some("2028-12-16"));
    let late = renew(&year, "2028-02-10").unwrap();
    assert_eq!(late.paid_through.as_deref(), Some("2029-02-09"));
    let once =
        licence_from_checkout("t", &plan(Term::OneTime, Seats::PerUser), "2026-12-17", 1).unwrap();
    assert_eq!(
        renew(&once, "2027-01-01").unwrap_err().code,
        "not_renewable"
    );
}

#[test]
fn cancelled_runs_to_the_end_of_the_paid_term_and_refunded_stops_now() {
    let mut year =
        licence_from_checkout("t", &plan(Term::Annual, Seats::PerUser), "2026-12-17", 1).unwrap();
    year.status = LicenceStatus::Cancelled;
    assert!(entitled(Some(&year), "2027-06-01", 1).is_ok());
    year.status = LicenceStatus::Refunded;
    assert_eq!(
        entitled(Some(&year), "2027-06-01", 1).unwrap_err().code,
        "licence_ended"
    );
    let mut once =
        licence_from_checkout("t", &plan(Term::OneTime, Seats::PerUser), "2026-12-17", 1).unwrap();
    once.status = LicenceStatus::Cancelled;
    assert_eq!(
        entitled(Some(&once), "2027-06-01", 1).unwrap_err().code,
        "licence_ended"
    );
}

#[test]
fn a_call_costs_its_tokens_rounded_up_and_charges_the_markup() {
    // Test prices only: $3 and $15 per million input and output tokens, cache read 10% and write 125%.
    let p = ModelPrice {
        input_per_mtok: 3_000_000,
        output_per_mtok: 15_000_000,
        cache_read_per_mtok: 300_000,
        cache_write_per_mtok: 3_750_000,
    };
    let u = Usage {
        input_tokens: 1_000,
        output_tokens: 500,
        cache_read_input_tokens: 10_000,
        cache_creation_input_tokens: 0,
    };
    // 1000*3 + 500*15 + 10000*0.3 = 3000 + 7500 + 3000 = 13,500 micro-dollars.
    assert_eq!(cost_micros(&p, &u), 13_500);
    assert_eq!(
        cost_micros(
            &p,
            &Usage {
                input_tokens: 1,
                ..Usage::default()
            }
        ),
        3
    );
    let tiny = ModelPrice {
        input_per_mtok: 1,
        ..p
    };
    assert_eq!(
        cost_micros(
            &tiny,
            &Usage {
                input_tokens: 1,
                ..Usage::default()
            }
        ),
        1,
        "never rounds to free"
    );
    assert_eq!(charge_micros(13_500, 5_000), 20_250);
    assert_eq!(charge_micros(1, 1), 2);
    let parsed: Usage = serde_json::from_str(r#"{"input_tokens":5,"output_tokens":7}"#).unwrap();
    assert_eq!(parsed.cache_read_input_tokens, 0);
}

#[test]
fn the_ledger_is_idempotent_and_refuses_ai_when_low() {
    let mut l = Ledger::default();
    let e = |kind, micros, r: &str| Entry {
        at: "2026-12-17T00:00:00Z".into(),
        kind,
        micros,
        reference: r.into(),
    };
    assert!(l.book(e(EntryKind::Starter, 5_000_000, "evt_1")).unwrap());
    assert!(
        !l.book(e(EntryKind::Starter, 5_000_000, "evt_1")).unwrap(),
        "a replayed webhook books nothing"
    );
    assert!(l.book(e(EntryKind::Usage, -20_250, "call_1")).unwrap());
    assert_eq!(l.balance(), 4_979_750);
    assert!(l.authorize(100_000).is_ok());
    assert_eq!(l.authorize(5_000_000).unwrap_err().code, "credit_low");
    assert_eq!(
        l.book(e(EntryKind::Usage, 10, "call_2")).unwrap_err().code,
        "entry_sign"
    );
    assert_eq!(
        l.book(e(EntryKind::Purchase, -1, "evt_2"))
            .unwrap_err()
            .code,
        "entry_sign"
    );
}

#[test]
fn stripe_signatures_are_checked_over_the_raw_body_and_time() {
    let secret = "whsec_test";
    let body = br#"{"id":"evt_1","type":"checkout.session.completed"}"#;
    let sign = |t: i64| {
        let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(format!("{t}.").as_bytes());
        mac.update(body);
        mac.finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    let now = 1_797_000_000;
    let good = format!("t={now},v1={},v0=ignored", sign(now));
    assert!(verify_stripe(&good, body, secret, now + 10, 300).is_ok());
    let rotated = format!("t={now},v1=deadbeef,v1={}", sign(now));
    assert!(
        verify_stripe(&rotated, body, secret, now, 300).is_ok(),
        "any v1 may match"
    );
    assert_eq!(
        verify_stripe(&good, body, secret, now + 301, 300)
            .unwrap_err()
            .code,
        "stripe_stale"
    );
    assert_eq!(
        verify_stripe(&good, b"{}", secret, now, 300)
            .unwrap_err()
            .code,
        "stripe_signature"
    );
    assert_eq!(
        verify_stripe(&good, body, "whsec_other", now, 300)
            .unwrap_err()
            .code,
        "stripe_signature"
    );
    assert_eq!(
        verify_stripe("v1=abc", body, secret, now, 300)
            .unwrap_err()
            .code,
        "stripe_signature"
    );
}

#[test]
fn a_reserves_licence_opens_payzone_and_a_payzone_licence_opens_only_payzone() {
    let mut pz = plan(Term::Monthly, Seats::PerUser);
    pz.product = Product::Payzone;
    let res =
        licence_from_checkout("t1", &plan(Term::Monthly, Seats::PerUser), "2026-12-01", 1).unwrap();
    let pzl = licence_from_checkout("t1", &pz, "2026-12-01", 1).unwrap();
    assert!(
        entitled_to(
            std::slice::from_ref(&res),
            "2026-12-10",
            1,
            Product::Payzone
        )
        .is_ok()
    );
    assert!(
        entitled_to(
            std::slice::from_ref(&res),
            "2026-12-10",
            1,
            Product::Reserves
        )
        .is_ok()
    );
    assert!(
        entitled_to(
            std::slice::from_ref(&pzl),
            "2026-12-10",
            1,
            Product::Payzone
        )
        .is_ok()
    );
    assert_eq!(
        entitled_to(
            std::slice::from_ref(&pzl),
            "2026-12-10",
            1,
            Product::Reserves
        )
        .unwrap_err()
        .code,
        "wrong_product"
    );
    // A licence saved before products existed reads as Reserves.
    let old: Plan = serde_json::from_str(
        r#"{"id":"m","name":"x","price_cents":1,"term":"monthly","seats":"per_user","starter_credit_micros":0}"#,
    )
    .unwrap();
    assert_eq!(old.product, Product::Reserves);
}

#[test]
fn an_ended_licence_has_30_days_to_renew_then_locks() {
    let mut l = licence_from_checkout(
        "t",
        &Plan {
            id: "monthly".into(),
            name: "x".into(),
            price_cents: 7_900,
            term: Term::Monthly,
            seats: Seats::PerUser,
            starter_credit_micros: 0,
            product: Product::Reserves,
        },
        "2026-11-21",
        1,
    )
    .unwrap();
    assert_eq!(l.paid_through.as_deref(), Some("2026-12-20"));
    // While Stripe collects the renewal nothing changes for a running subscription.
    assert_eq!(access(Some(&l), "2026-12-22"), Access::Open);
    let grace = Access::Grace {
        until: Some("2027-01-19".into()),
    };
    assert_eq!(access(Some(&l), "2026-12-23"), grace);
    // Stripe said it is over: from the next day.
    l.status = LicenceStatus::Cancelled;
    assert_eq!(access(Some(&l), "2026-12-20"), Access::Open);
    assert_eq!(access(Some(&l), "2026-12-21"), grace);
    assert_eq!(access(Some(&l), "2027-01-19"), grace);
    assert_eq!(access(Some(&l), "2027-01-20"), Access::Locked);
    // Paying late opens it again.
    let back = renew(&l, "2027-02-10").unwrap();
    assert_eq!(access(Some(&back), "2027-02-10"), Access::Open);
    // Never licensed: not locked here (the trial starts on their first visit).
    assert_eq!(access(None, "2027-02-10"), Access::Open);
}

#[test]
fn a_trial_locks_the_day_after_it_ends() {
    let mut l = licence_from_checkout(
        "t",
        &Plan {
            id: TRIAL_PLAN.into(),
            name: "Free trial".into(),
            price_cents: 1,
            term: Term::OneTime,
            seats: Seats::PerCompany,
            starter_credit_micros: 0,
            product: Product::Reserves,
        },
        "2026-12-22",
        1,
    )
    .unwrap();
    l.paid_through = Some(days_after("2026-12-22", 14));
    assert_eq!(l.paid_through.as_deref(), Some("2027-01-05"));
    assert_eq!(access(Some(&l), "2027-01-05"), Access::Open);
    assert_eq!(access(Some(&l), "2027-01-06"), Access::Locked);
}

#[test]
fn each_module_stands_on_its_own_licence_and_the_account_on_the_best_of_them() {
    let of = |product, id: &str, from: &str, term| {
        let p = Plan {
            id: id.into(),
            product,
            ..plan(term, Seats::PerUser)
        };
        licence_from_checkout("t", &p, from, 1).unwrap()
    };
    // Forecast ran out on 2026-11-30 (30 days to renew: 2026-12-30); Corestake runs to 2027-06-30.
    let forecast = of(Product::Reserves, "annual", "2025-12-01", Term::Annual);
    let stake = of(
        Product::Corestake,
        "corestake_monthly",
        "2026-07-01",
        Term::Annual,
    );
    let both = [forecast.clone(), stake.clone()];
    let day = "2026-12-20";
    assert!(entitled_to(&both, day, 1, Product::Corestake).is_ok());
    assert_eq!(
        entitled_to(&both, day, 1, Product::Payzone)
            .unwrap_err()
            .code,
        "licence_expired",
        "PayZone came with Forecast"
    );
    let grace = Access::Grace {
        until: Some("2026-12-30".into()),
    };
    assert_eq!(module_access(&both, day, Product::Reserves), grace);
    assert_eq!(module_access(&both, day, Product::Corestake), Access::Open);
    assert_eq!(account_access(&both, "2027-01-20"), Access::Open);
    assert_eq!(
        module_access(&both, "2027-01-20", Product::Reserves),
        Access::Locked
    );
    // A module it never had is locked, and says what to do; no licence at all is a first visit.
    let r = entitled_to(&both[1..], day, 1, Product::Reserves).unwrap_err();
    assert_eq!(r.code, "wrong_product");
    assert!(r.message.contains("Forecast"));
    assert_eq!(
        module_access(&both[1..], day, Product::Reserves),
        Access::Locked
    );
    assert_eq!(module_access(&[], day, Product::Reserves), Access::Open);

    // A running trial opens every module, and a bought licence speaks before it.
    let mut trial = of(Product::Reserves, TRIAL_PLAN, "2026-12-10", Term::OneTime);
    trial.paid_through = Some("2026-12-24".into());
    let with = [trial.clone(), stake.clone()];
    for m in Product::ALL {
        assert!(entitled_to(&with, day, 1, m).is_ok());
    }
    assert_eq!(lead(&with, day, 1, Some(Product::Corestake)), Some(&stake));
    assert_eq!(lead(&with, day, 1, Some(Product::Payzone)), Some(&trial));
    assert_eq!(
        module_access(&with, "2026-12-25", Product::Payzone),
        Access::Locked
    );
    let slots: Vec<_> = [&trial, &forecast, &stake].map(|l| l.slot()).into();
    assert_eq!(slots, ["LICENCE#trial", "LICENCE", "LICENCE#corestake"]);
}
