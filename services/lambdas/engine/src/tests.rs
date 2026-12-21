//! Ruling 69: the behaviour tests, ported from the reference's `engine.test.ts`, `analysis.test.ts` and
//! `parse.test.ts`, the ruling's new tests among them. `golden.rs` holds the figures; these hold the
//! rules, so a golden regenerated over a defect still fails here.

use std::collections::BTreeMap;
use std::sync::Arc;

use super::analysis::*;
use super::parse::*;
use super::*;

#[track_caller]
fn near(a: f64, b: f64, tol: f64) {
    assert!((a - b).abs() <= tol, "{a} not within {tol} of {b}");
}
fn deck(start: &str) -> Arc<Vec<PricePoint>> {
    Arc::new(flat_deck(start, 70.0, 3.5, 600))
}
fn market() -> Market {
    Market {
        oil_diff: -2.0,
        gas_diff: -0.5,
        btu_factor: 1.05,
        ngl_pct_wti: 0.3,
        ngl_yield_bbl_per_mmcf: 50.0,
        gathering_per_mcf: 0.3,
        transport_per_bbl: 1.0,
        sev_tax_oil_pct: 0.046,
        sev_tax_gas_pct: 0.075,
        sev_tax_ngl_pct: None,
        ad_val_pct: 0.02,
        water_disposal_per_bbl: Some(1.25),
        ..Market::default()
    }
}
fn ar(qi: f64, di: f64, b: f64, dmin: f64) -> ArpsParams {
    ArpsParams {
        qi,
        di,
        b,
        dmin,
        form: None,
    }
}
fn arps_fc(qi: f64, di: f64, b: f64) -> ForecastParams {
    ForecastParams {
        oil: StreamModel::arps(ar(qi, di, b, 0.06)),
        gas: StreamModel::arps(ar(qi * 3.0, di, b, 0.06)),
        t_start: 0,
        first_prod_month: "2026-09".to_string(),
        mode: ForecastMode::Manual,
        ..ForecastParams::default()
    }
}
fn base() -> CaseEconInput {
    CaseEconInput {
        id: "c".to_string(),
        name: "c".to_string(),
        category: "PDP".to_string(),
        interest_type: "nonop_wi".to_string(),
        wi: 0.5,
        nri: 0.4,
        forecast: arps_fc(100.0, 0.4, 0.8),
        market: market(),
        deck: deck("2026-09"),
        as_of: "2026-09-01".to_string(),
        loe_fixed: 3000.0,
        loe_var_boe: 2.0,
        overhead_per_month: 500.0,
        aro_usd: 50_000.0,
        ..CaseEconInput::default()
    }
}
fn with(f: impl FnOnce(&mut CaseEconInput)) -> CaseEconInput {
    let mut c = base();
    f(&mut c);
    c
}
fn run(c: &CaseEconInput) -> CaseEcon {
    run_case(c).unwrap()
}
fn row_at<'a>(e: &'a CaseEcon, month: &str) -> &'a EconRow {
    e.rows.iter().find(|r| r.month == month).unwrap()
}
fn vol_fit(vols: &[f64], opts: FitOpts) -> ArpsFit {
    fit_arps(&volumes_to_points(vols, DAYS_PER_MONTH), opts).unwrap()
}
fn step(trigger: Trigger, wi: f64, nri: Option<f64>) -> OwnershipStep {
    OwnershipStep {
        trigger,
        wi,
        nri,
        ..OwnershipStep::default()
    }
}
fn steps(list: Vec<OwnershipStep>) -> Option<Ownership> {
    Some(Ownership {
        steps: list,
        ..Ownership::default()
    })
}
fn dated(trigger: Trigger, month: &str, wi: f64, nri: f64) -> OwnershipStep {
    OwnershipStep {
        month: Some(month.to_string()),
        ..step(trigger, wi, Some(nri))
    }
}
fn capex(month: &str, usd: f64) -> CapexEntry {
    CapexEntry {
        month: month.to_string(),
        usd,
        note: None,
        escalate: true,
        ..CapexEntry::default()
    }
}
fn trend1(value: f64) -> Option<Trend> {
    Some(vec![TrendSegment {
        value,
        end_value: None,
        months: None,
    }])
}

// ---------- decline ----------

#[test]
fn rate_at_exponential_decay() {
    let p = ar(100.0, 0.5, 0.0, 0.06);
    assert_eq!(rate_at(&p, 0.0), 100.0);
    near(rate_at(&p, 12.0), 100.0 * (-0.5f64).exp(), 1e-9);
    assert!(rate_at(&p, 24.0) < rate_at(&p, 12.0));
    assert_eq!(rate_at(&ar(0.0, 0.5, 0.0, 0.06), 5.0), 0.0);
}
#[test]
fn rate_at_hyperbolic_then_terminal_exponential() {
    let p = ar(1000.0, 1.5, 1.0, 0.07);
    near(rate_at(&p, 12.0), 1000.0 / 2.5, 1e-9);
    let mut prev = f64::INFINITY;
    for m in (0..=360).step_by(6) {
        let q = rate_at(&p, f64::from(m));
        assert!(q < prev);
        prev = q;
    }
    near(
        effective_annual_decline(&p, 300.0),
        1.0 - (-0.07f64).exp(),
        1e-3,
    );
    assert!(rate_at(&p, 24.0) > rate_at(&ar(1000.0, 1.5, 0.0, 0.07), 24.0));
}
#[test]
fn effective_annual_decline_sanity() {
    let permian = ar(800.0, 1.6, 1.0, 0.07);
    let d1 = effective_annual_decline(&permian, 0.0);
    assert!(d1 > 0.55 && d1 < 0.8, "{d1}");
    assert!(effective_annual_decline(&permian, 48.0) < d1);
    assert_eq!(effective_annual_decline(&ar(0.0, 1.0, 1.0, 0.07), 0.0), 0.0);
    assert!(effective_annual_decline(&ar(50.0, 0.12, 0.3, 0.06), 0.0) < 0.2);
}
#[test]
fn the_fit_recovers_parameters_and_refuses_too_little_history() {
    let truth = ar(650.0, 1.2, 0.9, 0.06);
    let vols = monthly_volumes(&truth, 0.0, 36, DAYS_PER_MONTH);
    let fit = vol_fit(&vols, FitOpts::default());
    near(fit.p.qi, truth.qi, truth.qi * 0.05);
    near(fit.p.di, truth.di, 0.31);
    near(fit.p.b, truth.b, 0.21);
    let at60 = rate_at(&truth, 60.0);
    near(rate_at(&fit.p, 60.0), at60, at60 * 0.1);
    let refused = fit_arps(
        &[
            FitPoint { t: 0.0, rate: 1.0 },
            FitPoint { t: 1.0, rate: 2.0 },
        ],
        FitOpts::default(),
    );
    assert!(refused.is_err());
}
#[test]
fn harmonic_and_exponential_are_named_and_the_fit_can_be_forced() {
    assert_eq!(form_of(1.0, None), ArpsForm::Harmonic);
    assert_eq!(form_of(0.0, None), ArpsForm::Exponential);
    assert_eq!(form_of(0.7, None), ArpsForm::Hyperbolic);
    let vols: Vec<f64> = (0..24)
        .map(|t| (500.0 / (1.0 + (0.6 * f64::from(t)) / 12.0)) * DAYS_PER_MONTH)
        .collect();
    let free = vol_fit(
        &vols,
        FitOpts {
            dmin: Some(0.02),
            ..FitOpts::default()
        },
    );
    let forced = vol_fit(
        &vols,
        FitOpts {
            dmin: Some(0.02),
            form: Some(ArpsForm::Exponential),
            ..FitOpts::default()
        },
    );
    assert!((free.p.b - 1.0).abs() < 0.15, "{}", free.p.b);
    assert_eq!(forced.p.b, 0.0);
    assert!(forced.rmse > free.rmse);
}
#[test]
fn the_b_grid_reaches_two_for_early_transient_flow() {
    let vols: Vec<f64> = (0..18)
        .map(|t| {
            (1000.0 / (1.0 + (1.8 * 2.5 * f64::from(t)) / 12.0).powf(1.0 / 1.8)) * DAYS_PER_MONTH
        })
        .collect();
    let f = vol_fit(
        &vols,
        FitOpts {
            dmin: Some(0.06),
            ..FitOpts::default()
        },
    );
    assert!(f.p.b >= 1.5, "{}", f.p.b);
    assert!(f.r2 > 0.99);
}
#[test]
fn a_segmented_stream_holds_flat_then_declines_from_the_held_rate() {
    let s = SegmentedStream {
        end_months: None,
        segments: vec![
            Segment {
                kind: SegKind::Flat,
                qi: Some(300.0),
                months: Some(6.0),
                ..Segment::default()
            },
            Segment {
                kind: SegKind::Arps,
                di: Some(0.5),
                b: Some(0.5),
                dmin: Some(0.06),
                ..Segment::default()
            },
        ],
        shift: None,
    };
    assert_eq!(segment_rate(&s, 0.0), 300.0);
    assert_eq!(segment_rate(&s, 5.9), 300.0);
    assert!(segment_rate(&s, 6.0) <= 300.0 && segment_rate(&s, 6.0) > 295.0);
    assert!(segment_rate(&s, 30.0) < segment_rate(&s, 12.0));
    let r = SegmentedStream {
        end_months: None,
        segments: vec![
            Segment {
                kind: SegKind::Ramp,
                qi: Some(0.0),
                q_end: Some(300.0),
                months: Some(3.0),
                ..Segment::default()
            },
            Segment {
                kind: SegKind::Flat,
                ..Segment::default()
            },
        ],
        shift: None,
    };
    assert_eq!(segment_rate(&r, 0.0), 0.0);
    near(segment_rate(&r, 1.5), 150.0, 1e-9);
    assert_eq!(segment_rate(&r, 3.0), 300.0);
    assert_eq!(segment_rate(&r, 40.0), 300.0);
}
#[test]
fn rate_versus_cumulative_recovers_the_eur_of_an_exponential_decline() {
    let (qi, di) = (200.0, 0.3);
    let monthly: Vec<f64> = (0..60)
        .map(|t| rate_at(&ar(qi, di, 0.0, 0.01), f64::from(t) + 0.5) * DAYS_PER_MONTH)
        .collect();
    let f = fit_rate_cum(&monthly, DAYS_PER_MONTH).unwrap();
    let eur = qi * 365.0 / di;
    assert!((f.eur - eur).abs() / eur < 0.03, "{} {eur}", f.eur);
    assert!((f.di - di).abs() / di < 0.05);
    assert!(f.r2 > 0.999);
}

// ---------- ratio streams ----------

#[test]
fn a_trend_interpolates_within_a_segment_and_holds_after_the_last() {
    let t = vec![
        TrendSegment {
            value: 1000.0,
            end_value: Some(2000.0),
            months: Some(10.0),
        },
        TrendSegment {
            value: 2000.0,
            end_value: None,
            months: None,
        },
    ];
    assert_eq!(trend_at(Some(&t), 0.0), Some(1000.0));
    assert_eq!(trend_at(Some(&t), 5.0), Some(1500.0));
    assert_eq!(trend_at(Some(&t), 10.0), Some(2000.0));
    assert_eq!(trend_at(Some(&t), 100.0), Some(2000.0));
    assert_eq!(trend_at(None, 3.0), None);
}
#[test]
fn gas_from_a_gor_trend_and_water_from_a_wor_trend_with_disposal_cost() {
    let e = run(&with(|c| {
        c.forecast.ratios = Some(Ratios {
            gor: trend1(2000.0),
            wor: trend1(3.0),
            ..Ratios::default()
        });
        c.months = Some(24);
    }));
    let r = &e.rows[0];
    near(r.gas, r.oil * 2.0, 1e-6);
    near(r.water, r.oil * 3.0, 1e-6);
    near(r.water_cost, r.water * 1.25 * 0.5, 1e-6);
    let no_water = run(&with(|c| {
        c.forecast.ratios = Some(Ratios {
            gor: trend1(2000.0),
            ..Ratios::default()
        });
        c.months = Some(24);
    }));
    assert!(e.net_cf < no_water.net_cf);
}
#[test]
fn water_cut_converts_to_water_volume() {
    let e = run(&with(|c| {
        c.forecast.ratios = Some(Ratios {
            water_cut: trend1(0.8),
            ..Ratios::default()
        });
        c.months = Some(3);
    }));
    near(e.rows[0].water, e.rows[0].oil * 4.0, 1e-6);
}

// ---------- ownership ----------

#[test]
fn nri_derives_from_wi_and_burdens_and_a_royalty_has_none() {
    let own = Ownership {
        royalty: 0.2,
        orri: 0.03,
        steps: vec![step(Trigger::Start, 0.5, None)],
        ..Ownership::default()
    };
    near(
        nri_of(&step(Trigger::Start, 0.5, None), &own),
        0.5 * 0.77,
        1e-12,
    );
    let roy = Ownership {
        steps: vec![step(Trigger::Start, 0.0, Some(0.05))],
        ..Ownership::default()
    };
    assert_eq!(nri_of(&step(Trigger::Start, 0.0, Some(0.05)), &roy), 0.05);
}
#[test]
fn a_calendar_dated_step_changes_the_interest_from_that_month() {
    let e = run(&with(|c| {
        c.ownership = steps(vec![
            step(Trigger::Start, 1.0, Some(0.8)),
            dated(Trigger::Month, "2027-01", 0.5, 0.4),
        ]);
        c.months = Some(12);
    }));
    assert_eq!(e.rows[0].nri, 0.8);
    assert_eq!(e.rows[2].nri, 0.8);
    let jan = row_at(&e, "2027-01");
    assert_eq!(jan.nri, 0.4);
    assert_eq!(jan.wi, 0.5);
    assert_eq!(e.reversion_month, None);
}
#[test]
fn a_back_in_after_payout_reverts_once_operating_cash_has_recovered_the_capital() {
    let e = run(&with(|c| {
        c.ownership = Some(Ownership {
            royalty: 0.2,
            steps: vec![
                step(Trigger::Start, 1.0, None),
                step(Trigger::Payout, 0.5, None),
            ],
            ..Ownership::default()
        });
        c.capex = vec![capex("2026-10", 3_000_000.0)];
        c.forecast = arps_fc(300.0, 0.3, 0.6);
        c.loe_fixed = 2000.0;
        c.months = Some(120);
    }));
    let month = e.reversion_month.clone().unwrap();
    let idx = e.rows.iter().position(|r| r.month == month).unwrap();
    assert!(idx > 3);
    assert_eq!(e.rows[idx - 1].wi, 1.0);
    assert_eq!(e.rows[idx].wi, 0.5);
    near(e.rows[idx].nri, 0.4, 1e-12);
    let cash = |n: usize| -> f64 {
        e.rows[..n]
            .iter()
            .map(|r| r.gross_rev - r.taxes - r.loe - r.overhead - r.water_cost)
            .sum()
    };
    assert!(cash(idx) >= 3_000_000.0);
    assert!(cash(idx - 1) < 3_000_000.0);
}
#[test]
fn a_payout_multiple_delays_reversion_and_a_dollar_payout_is_a_plain_threshold() {
    let of = |multiple: Option<f64>, usd: Option<f64>| {
        run(&with(|c| {
            c.ownership = steps(vec![
                step(Trigger::Start, 1.0, Some(0.8)),
                OwnershipStep {
                    payout_multiple: multiple,
                    payout_usd: usd,
                    ..step(Trigger::Payout, 0.5, Some(0.4))
                },
            ]);
            c.capex = vec![capex("2026-10", 500_000.0)];
            c.forecast = arps_fc(300.0, 0.3, 0.6);
            c.months = Some(240);
        }))
    };
    let one = of(None, None);
    let two = of(Some(2.0), None);
    let usd = of(None, Some(100_000.0));
    assert!(one.reversion_month < two.reversion_month);
    assert!(usd.reversion_month < one.reversion_month);
    assert!(two.pv10() > one.pv10());
}

// ---------- costs, salvage, limits, severance ----------

#[test]
fn cost_escalation_raises_costs_while_prices_come_from_the_deck_unchanged() {
    let flat = run(&with(|c| {
        c.forecast = arps_fc(100.0, 0.05, 0.5);
        c.months = Some(60);
    }));
    let esc = run(&with(|c| {
        c.forecast = arps_fc(100.0, 0.05, 0.5);
        c.months = Some(60);
        c.cost_esc_pct = Some(0.03);
    }));
    near(flat.rows[0].loe, esc.rows[0].loe, 1e-6);
    let (f, e) = (&flat.rows[48], &esc.rows[48]);
    assert_eq!(f.oil_price, e.oil_price);
    assert_eq!(f.oil, e.oil);
    near(e.overhead / f.overhead, 1.03f64.powi(4), 1e-6);
    assert!(esc.net_cf < flat.net_cf);
}
#[test]
fn salvage_is_credited_at_abandonment_and_aro_is_charged_there() {
    let e = run(&with(|c| {
        c.forecast = arps_fc(20.0, 1.5, 0.3);
        c.loe_fixed = 4000.0;
        c.salvage_usd = 30_000.0;
        c.aro_usd = 50_000.0;
        c.months = Some(600);
    }));
    assert!(e.economic_limit_hit);
    assert!(e.limit_reason.is_some());
    let last = e.rows.last().unwrap();
    near(last.aro, 25_000.0, 1e-6);
    near(last.salvage, 15_000.0, 1e-6);
    assert_eq!(e.salvage, 15_000.0);
}
#[test]
fn a_rate_floor_ends_a_well_the_cash_flow_test_would_keep_alive() {
    let cash = run(&with(|c| {
        c.forecast = arps_fc(50.0, 0.5, 0.5);
        c.loe_fixed = 500.0;
        c.months = Some(600);
    }));
    let rate = run(&with(|c| {
        c.forecast = arps_fc(50.0, 0.5, 0.5);
        c.loe_fixed = 500.0;
        c.months = Some(600);
        c.econ_limit = Some(EconLimit {
            mode: Some(LimitMode::Rate),
            min_rate_boe_per_day: Some(10.0),
            ..EconLimit::default()
        });
    }));
    assert!(rate.life_months < cash.life_months);
    assert!(
        rate.limit_reason
            .as_deref()
            .unwrap()
            .contains("rate below 10")
    );
    let capped = run(&with(|c| {
        c.forecast = arps_fc(50.0, 0.5, 0.5);
        c.loe_fixed = 500.0;
        c.econ_limit = Some(EconLimit {
            mode: Some(LimitMode::None),
            max_life_months: Some(36),
            ..EconLimit::default()
        });
    }));
    assert!(capped.rows.len() <= 36);
}
#[test]
fn a_case_level_severance_rate_distinguishes_oil_from_gas() {
    let e = run(&with(|c| {
        c.sev_tax_oil_pct = Some(0.1);
        c.sev_tax_gas_pct = Some(0.0);
        c.months = Some(2);
    }));
    let r = &e.rows[0];
    let expected =
        (r.oil * r.oil_price * 0.1 + r.ngl * r.ngl_price * 0.1) * r.nri + r.gross_rev * 0.02;
    near(r.taxes, expected, 1e-6);
}
fn seed_severance() -> Arc<SeveranceTable> {
    let la = StateSeverance {
        state: "LA".to_string(),
        name: "Louisiana".to_string(),
        reviewed_on: None,
        base: SeveranceRates {
            oil: 0.125,
            gas: 0.04,
            ngl: None,
            note: None,
            terms: SevTerms::default(),
        },
        incentives: vec![Incentive {
            id: "horizontal".to_string(),
            label: "Horizontal well".to_string(),
            oil: 0.0,
            gas: 0.0,
            ngl: None,
            note: None,
            terms: SevTerms::default(),
        }],
    };
    Arc::new([("LA".to_string(), la)].into_iter().collect())
}
#[test]
fn a_state_incentive_applies_until_its_end_month_then_the_statutory_rate_returns() {
    let table = seed_severance();
    let choice = |until: &str| SeveranceChoice {
        source: SevSource::State,
        state: Some("LA".to_string()),
        incentive: Some("horizontal".to_string()),
        incentive_until: Some(until.to_string()),
        ..SeveranceChoice::default()
    };
    let during = severance_for(&choice("2027-06"), &market(), "2027-03", Some(&table));
    let after = severance_for(&choice("2027-06"), &market(), "2027-07", Some(&table));
    assert_eq!(during.oil, 0.0);
    assert!(during.basis.contains("Horizontal"), "{}", during.basis);
    assert_eq!(after.oil, 0.125);
    assert!(after.basis.contains("statutory"), "{}", after.basis);
    let unknown = SeveranceChoice {
        source: SevSource::State,
        state: Some("ZZ".to_string()),
        ..SeveranceChoice::default()
    };
    assert_eq!(
        severance_for(&unknown, &market(), "2027-01", Some(&table)).basis,
        "market"
    );
    let e = run(&with(|c| {
        c.severance = Some(choice("2027-02"));
        c.severance_table = Some(table.clone());
        c.months = Some(12);
    }));
    assert!(e.rows[0].sev_basis.contains("Horizontal"));
    assert_eq!(e.rows[11].sev_basis, "LA statutory");
    assert!(e.rows[11].taxes > e.rows[0].taxes * 1.5);
}

// ---------- income tax ----------

#[test]
fn after_tax_is_lower_depletion_is_taken_and_idc_is_expensed_in_the_year_spent() {
    let e = run(&with(|c| {
        c.forecast = arps_fc(200.0, 0.3, 0.7);
        c.capex = vec![capex("2026-10", 1_000_000.0)];
        c.tax = Some(IncomeTaxParams {
            leasehold_cost_usd: 200_000.0,
            ..DEFAULT_INCOME_TAX
        });
        c.months = Some(240);
    }));
    assert!(e.income_tax > 0.0);
    assert!(e.at_net_cf < e.net_cf);
    assert!(e.at_pv10() < e.pv10());
    let t0 = &e.tax_detail[0];
    near(t0.idc_expense, 350_000.0, 1e-6);
    assert!(e.tax_detail.iter().any(|t| t.depletion > 0.0));
    assert_eq!(t0.income_tax, 0.0);
    assert!(e.tax_detail.iter().any(|t| t.carryforward_used > 0.0));
    assert!(e.tax_detail[14].depreciation > 0.0);
}
#[test]
fn with_tax_disabled_after_tax_equals_pre_tax() {
    let e = run(&with(|c| {
        c.tax = Some(IncomeTaxParams {
            enabled: false,
            ..DEFAULT_INCOME_TAX
        });
        c.months = Some(24);
    }));
    assert_eq!(e.income_tax, 0.0);
    assert_eq!(e.at_net_cf, e.net_cf);
}
#[test]
fn percentage_depletion_is_capped_at_the_propertys_net_income() {
    let rows = [EconRow {
        gross_rev: 1000.0,
        taxes: 50.0,
        loe: 900.0,
        net_cf: 50.0,
        oil: 10.0,
        net_oil: 8.0,
        ..EconRow::default()
    }];
    let t = income_tax_rows(
        &rows,
        &IncomeTaxParams {
            depletion_method: DepletionMethod::Percentage,
            ..DEFAULT_INCOME_TAX
        },
        100.0,
        6.0,
    );
    near(t[0].depletion, 50.0, 1e-9);
}

// ---------- categories ----------

#[test]
fn vendor_spellings_of_categories_are_recognised_and_unknowns_refused() {
    assert_eq!(normalize_category("Probable"), Some("PROB"));
    assert_eq!(normalize_category("2P"), Some("PROB"));
    assert_eq!(normalize_category("possible"), Some("POSS"));
    assert_eq!(normalize_category("PDNP"), Some("PDNP"));
    assert_eq!(normalize_category("behind pipe"), Some("PDNP"));
    assert_eq!(normalize_category("Proved Undeveloped"), Some("PUD"));
    assert_eq!(normalize_category("XYZ"), None);
    assert_eq!(normalize_category(""), None);
}
fn class_of_book(a: &Aggregate, k: &str) -> CatSummary {
    a.by_class.iter().find(|x| x.0 == k).unwrap().1.clone()
}
#[test]
fn classes_are_cumulative() {
    let mk = |cat: &str, q: f64| {
        run(&with(|c| {
            c.id = cat.to_string();
            c.category = cat.to_string();
            c.forecast = arps_fc(q, 0.3, 0.7);
            c.start_month = Some("2027-01".to_string());
            c.months = Some(60);
        }))
    };
    let all = [
        mk("PDP", 100.0),
        mk("PUD", 80.0),
        mk("PROB", 60.0),
        mk("POSS", 40.0),
    ];
    let refs: Vec<&CaseEcon> = all.iter().collect();
    let a = aggregate(&refs, None);
    assert_eq!(class_of("PUD"), "1P");
    assert_eq!(class_of("PROB"), "2P");
    assert_eq!(class_of("POSS"), "3P");
    let (p1, p2, p3) = (
        class_of_book(&a, "1P"),
        class_of_book(&a, "2P"),
        class_of_book(&a, "3P"),
    );
    assert_eq!((p1.cases, p2.cases, p3.cases), (2, 3, 4));
    assert!(p1.net_oil < p2.net_oil && p2.net_oil < p3.net_oil);
    near(p3.net_oil, a.totals.net_oil, 1e-6);
}
#[test]
fn aggregation_by_an_arbitrary_key_and_by_year() {
    let cases: Vec<CaseEcon> = ["a", "b", "c"]
        .iter()
        .map(|id| run(&with(|c| c.id = (*id).to_string())))
        .collect();
    let refs: Vec<&CaseEcon> = cases.iter().collect();
    let key = |r: &CaseEcon| {
        if r.id == "c" {
            "Lease Two"
        } else {
            "Lease One"
        }
        .to_string()
    };
    let a = aggregate(&refs, Some(&key));
    let g = a.by_group.unwrap();
    assert_eq!(g.iter().find(|x| x.0 == "Lease One").unwrap().1.cases, 2);
    assert_eq!(g.iter().find(|x| x.0 == "Lease Two").unwrap().1.cases, 1);
    let one = run(&base());
    let two = run(&with(|c| {
        c.category = "PUD".to_string();
        c.start_month = Some("2027-06".to_string());
    }));
    let a = aggregate(&[&one, &two], None);
    assert_eq!(a.cases, 2);
    let pv = |k: &str| a.by_category.iter().find(|x| x.0 == k).unwrap().1.pv10;
    near(a.totals.pv[&10], pv("PDP") + pv("PUD"), 1.0);
    assert!(a.annual.len() > 5);
    near(a.annual.last().unwrap().cum_cf, a.totals.net_cf, 1.0);
}
#[test]
fn coordinate_helpers() {
    assert!(valid_lat_lon(31.9, -102.1));
    assert!(!valid_lat_lon(0.0, 0.0));
    assert!(!valid_lat_lon(31.9, 102.1));
    near(distance_miles((31.9, -102.1), (32.9, -102.1)), 69.0, 2.0);
}

// ---------- projects ----------

fn job(arrest_pct: f64, first_prod_month: &str) -> ProjectAdd {
    ProjectAdd {
        id: "p".to_string(),
        name: "lift".to_string(),
        kind: "artificial_lift".to_string(),
        first_prod_month: first_prod_month.to_string(),
        risk: 1.0,
        oil: ar(0.0, 1.0, 0.0, 0.06),
        gas: ar(0.0, 1.0, 0.0, 0.06),
        capex: vec![],
        loe_delta_month: 0.0,
        aro_delta_usd: 0.0,
        arrest_pct,
    }
}
#[test]
fn decline_arrest_is_bounded_by_the_base_rate_at_the_job_and_resumes_declining() {
    let of = |adds: Vec<ProjectAdd>| {
        run(&with(|c| {
            c.forecast = arps_fc(100.0, 0.5, 0.5);
            c.months = Some(120);
            c.adds = adds;
        }))
    };
    let no_job = of(vec![]);
    let held = of(vec![job(1.0, "2027-09")]);
    let at = held.rows.iter().position(|r| r.month == "2027-09").unwrap();
    let base_at_job = no_job.rows[at].oil;
    let per_day = |r: &EconRow| r.oil / days_in_month(&r.month);
    for i in at..at + 60 {
        assert!(
            per_day(&held.rows[i]) <= per_day(&no_job.rows[at]) + 1e-6,
            "month {i}"
        );
        assert!(held.rows[i].oil >= no_job.rows[i].oil - 1e-9);
    }
    let half = of(vec![job(0.5, "2027-09")]);
    let k = at + 24;
    assert!(half.rows[k].oil > no_job.rows[k].oil && half.rows[k].oil < held.rows[k].oil);
    assert!((held.rows[k].oil - base_at_job).abs() < base_at_job * 0.02);
}
#[test]
fn an_undeveloped_case_with_a_project_keeps_consistent_time_coordinates() {
    let e = run(&with(|c| {
        c.category = "PUD".to_string();
        c.start_month = Some("2027-06".to_string());
        c.forecast = arps_fc(100.0, 0.5, 0.5);
        c.months = Some(60);
        c.adds = vec![job(1.0, "2028-01")];
    }));
    assert_eq!(row_at(&e, "2027-05").oil, 0.0);
    let first = row_at(&e, "2027-06").oil;
    for r in e.rows.iter().filter(|x| x.month.as_str() >= "2028-01") {
        assert!(r.oil <= first + 1e-6);
    }
}
fn proj_base() -> CaseEconInput {
    with(|c| {
        c.wi = 1.0;
        c.nri = 0.78;
        c.months = Some(240);
        c.loe_fixed = 6000.0;
        c.loe_var_boe = 3.0;
        c.overhead_per_month = 0.0;
        c.aro_usd = 60_000.0;
        c.forecast = ForecastParams {
            oil: StreamModel::arps(ar(50.0, 0.35, 0.9, 0.06)),
            gas: StreamModel::arps(ar(100.0, 0.35, 0.9, 0.06)),
            t_start: 24,
            first_prod_month: "2024-09".to_string(),
            mode: ForecastMode::Auto,
            has_history: true,
            ..ForecastParams::default()
        };
    })
}
#[test]
fn a_projects_volumes_are_incremental_and_the_parent_keeps_declining_underneath() {
    let without = run(&proj_base());
    let add = ProjectAdd {
        id: "p1".to_string(),
        name: "Workover".to_string(),
        kind: "workover".to_string(),
        first_prod_month: "2026-11".to_string(),
        risk: 1.0,
        oil: ar(20.0, 0.8, 0.5, 0.08),
        gas: ar(0.0, 0.8, 0.5, 0.08),
        capex: vec![("2026-10".to_string(), 100_000.0)],
        loe_delta_month: 500.0,
        aro_delta_usd: 0.0,
        arrest_pct: 0.0,
    };
    let mut c = proj_base();
    c.adds = vec![add.clone()];
    let with_job = run(&c);
    near(
        row_at(&with_job, "2026-10").oil,
        row_at(&without, "2026-10").oil,
        1e-6,
    );
    let lift = row_at(&with_job, "2026-11").oil - row_at(&without, "2026-11").oil;
    near(lift, rate_at(&add.oil, 0.5) * 30.0, 0.01);
    assert!(lift > 560.0 && lift < 610.0);
    assert_eq!(row_at(&with_job, "2026-10").capex, 100_000.0);
    assert_eq!((with_job.projects, without.projects), (1, 0));
    assert!(with_job.pv10() > without.pv10());
}
#[test]
fn risk_scales_the_added_volumes_and_arrest_holds_the_base_up() {
    let mut b = proj_base();
    b.forecast = ForecastParams {
        oil: StreamModel::arps(ar(60.0, 0.7, 0.9, 0.06)),
        gas: StreamModel::arps(ar(0.0, 0.7, 0.9, 0.06)),
        t_start: 12,
        first_prod_month: "2025-09".to_string(),
        mode: ForecastMode::Auto,
        has_history: true,
        ..ForecastParams::default()
    };
    b.months = Some(120);
    b.loe_fixed = 4000.0;
    b.aro_usd = 0.0;
    let mk = |risk: f64, arrest_pct: f64| {
        let mut c = b.clone();
        c.adds = vec![ProjectAdd {
            id: "p".to_string(),
            name: "job".to_string(),
            kind: "refrac".to_string(),
            first_prod_month: "2026-10".to_string(),
            risk,
            oil: ar(30.0, 0.8, 0.6, 0.08),
            gas: ar(0.0, 0.8, 0.6, 0.08),
            capex: vec![("2026-10".to_string(), 50_000.0)],
            loe_delta_month: 0.0,
            aro_delta_usd: 0.0,
            arrest_pct,
        }];
        run(&c)
    };
    let sure = mk(1.0, 0.0);
    let half = mk(0.5, 0.0);
    let base_oil = row_at(&run(&b), "2026-10").oil;
    near(
        row_at(&half, "2026-10").oil - base_oil,
        (row_at(&sure, "2026-10").oil - base_oil) / 2.0,
        1e-6,
    );
    assert!(row_at(&mk(1.0, 1.0), "2028-10").oil > row_at(&sure, "2028-10").oil);
}
#[test]
fn payout_waits_for_the_capital_to_actually_go_out() {
    let r = run(&with(|c| {
        c.category = "PDNP".to_string();
        c.interest_type = "operated_wi".to_string();
        c.wi = 1.0;
        c.nri = 1.0;
        c.market = Market {
            oil_diff: 0.0,
            gas_diff: 0.0,
            btu_factor: 1.0,
            ngl_pct_wti: 0.0,
            ngl_yield_bbl_per_mmcf: 0.0,
            gathering_per_mcf: 0.0,
            transport_per_bbl: 0.0,
            sev_tax_oil_pct: 0.0,
            sev_tax_gas_pct: 0.0,
            ad_val_pct: 0.0,
            ..market()
        };
        c.months = Some(120);
        c.loe_fixed = 0.0;
        c.loe_var_boe = 0.0;
        c.overhead_per_month = 0.0;
        c.aro_usd = 0.0;
        c.forecast = ForecastParams {
            oil: StreamModel::arps(ar(40.0, 0.5, 0.9, 0.06)),
            gas: StreamModel::arps(ar(0.0, 0.5, 0.9, 0.06)),
            t_start: 0,
            first_prod_month: "2027-01".to_string(),
            mode: ForecastMode::TypeCurve,
            ..ForecastParams::default()
        };
        c.capex = vec![capex("2026-12", 400_000.0)];
        c.start_month = Some("2027-01".to_string());
    }));
    assert!(r.payout_months.unwrap_or(0) > 3, "{:?}", r.payout_months);
    assert!(r.rows[..2].iter().all(|x| x.capex == 0.0));
}
#[test]
fn irr_finds_the_meaningful_root_including_with_a_plugging_cost_at_the_end() {
    let flat = |first: f64, n: usize, x: f64| {
        let mut v = vec![first];
        v.extend(std::iter::repeat_n(x, n));
        v
    };
    assert_eq!(irr_monthly(&flat(-100.0, 12, 100.0 / 12.0)), Some(0.0));
    assert!(irr_monthly(&flat(-100.0, 12, 10.0)).unwrap() > 0.3);
    assert!(irr_monthly(&flat(-100.0, 12, 5.0)).unwrap() < 0.0);
    assert_eq!(irr_monthly(&[100.0, 100.0]), None);
    assert_eq!(irr_monthly(&[-100.0, -100.0]), None);
    let mut aro = flat(-500.0, 60, 30.0);
    aro.push(-400.0);
    let with_aro = irr_monthly(&aro).unwrap();
    assert!(with_aro > 0.0 && with_aro < 5.0);
    assert_eq!(irr_monthly(&flat(-1.0, 120, 100.0)), Some(IRR_CEILING));
}

// ---------- scenarios ----------

#[test]
fn scenario_multipliers_move_the_right_lines_and_nothing_else() {
    let of = |adj: Adjust| {
        let e = run(&with(|c| {
            c.months = Some(24);
            c.adjust = Some(adj);
        }));
        e.rows[0].clone()
    };
    let r0 = of(Adjust::default());
    let lo = of(Adjust::of(AdjustKey::OilPriceMult, 0.8));
    near(lo.oil_price, 70.0 * 0.8 - 2.0 - 1.0, 1e-9);
    assert_eq!(lo.gas_price, r0.gas_price);
    assert_eq!(lo.oil, r0.oil);
    let cost = of(Adjust::of(AdjustKey::LoeMult, 1.5));
    near(cost.loe / r0.loe, 1.5, 1e-9);
    assert_eq!(cost.overhead, r0.overhead);
    let late = run(&with(|c| {
        c.category = "PUD".to_string();
        c.start_month = Some("2027-01".to_string());
        c.capex = vec![capex("2026-12", 100.0)];
        c.months = Some(24);
        c.adjust = Some(Adjust::of(AdjustKey::DelayMonths, 6.0));
    }));
    assert_eq!(
        late.rows.iter().find(|r| r.capex > 0.0).unwrap().month,
        "2027-06"
    );
    assert_eq!(
        late.rows.iter().find(|r| r.oil > 0.0).unwrap().month,
        "2027-07"
    );
}

// ---------- LOE and forecasts ----------

fn months_from(start: &str, n: i32) -> Vec<String> {
    (0..n).map(|i| add_months(start, i)).collect()
}
fn arps_rate(qi: f64, di: f64, b: f64, t: f64) -> f64 {
    qi / (1.0 + (b * di * t) / 12.0).powf(1.0 / b)
}
fn prod(month: &str, oil: f64, gas: f64) -> ProdMonth {
    ProdMonth {
        month: month.to_string(),
        oil,
        gas,
        ..ProdMonth::default()
    }
}
fn cost(month: &str, loe: f64) -> CostMonth {
    CostMonth {
        month: month.to_string(),
        loe,
        ..CostMonth::default()
    }
}
#[test]
fn loe_stats_split_fixed_and_variable_and_report_per_boe() {
    let months = months_from("2024-01", 24);
    let p: Vec<ProdMonth> = months
        .iter()
        .enumerate()
        .map(|(i, m)| prod(m, 1000.0 - i as f64 * 20.0, 0.0))
        .collect();
    let c: Vec<CostMonth> = months
        .iter()
        .enumerate()
        .map(|(i, m)| cost(m, 5000.0 + 2.0 * (1000.0 - i as f64 * 20.0)))
        .collect();
    let st = loe_stats(&c, &p, &DEFAULT_KNOBS);
    assert_eq!(st.months, 24);
    assert!((st.fixed - 5000.0).abs() < 50.0, "{}", st.fixed);
    assert!((st.var_per_boe - 2.0).abs() < 0.1);
    assert!(st.r2 > 0.99);
    assert_eq!(loe_stats(&[], &[], &DEFAULT_KNOBS).months, 0);
}
#[test]
fn loe_stats_fall_back_to_all_fixed_when_volumes_are_missing() {
    let c: Vec<CostMonth> = months_from("2024-01", 12)
        .iter()
        .map(|m| cost(m, 4000.0))
        .collect();
    let st = loe_stats(&c, &[], &DEFAULT_KNOBS);
    assert_eq!(st.var_per_boe, 0.0);
    assert_eq!(st.fixed.round(), 4000.0);
    assert_eq!(st.avg_monthly12.round(), 4000.0);
}
#[test]
fn the_boe_ratio_is_a_knob_the_run_reads() {
    let p = [prod("2025-01", 100.0, 600.0)];
    let c = [cost("2025-01", 1000.0)];
    assert_eq!(loe_stats(&c, &p, &DEFAULT_KNOBS).series[0].boe, 200.0);
    let knobs = ReserveKnobs {
        boe_gas: 20.0,
        ..DEFAULT_KNOBS
    };
    assert_eq!(loe_stats(&c, &p, &knobs).series[0].boe, 130.0);
}
fn hist30(gas: bool) -> Vec<ProdMonth> {
    months_from("2023-01", 30)
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let t = i as f64;
            prod(
                m,
                arps_rate(500.0, 0.6, 0.9, t) * 30.4375,
                if gas {
                    arps_rate(900.0, 0.6, 0.9, t) * 30.4375
                } else {
                    0.0
                },
            )
        })
        .collect()
}
fn fc_input(history: Vec<ProdMonth>, mode: ForecastMode) -> ForecastInput {
    ForecastInput {
        history,
        as_of: "2025-07-01".to_string(),
        mode,
        first_prod_date: Some("2023-01-01".to_string()),
        ..ForecastInput::default()
    }
}
#[test]
fn build_forecast_fits_history_and_anchors_the_rate_to_the_recent_months() {
    let f = build_forecast(&fc_input(hist30(true), ForecastMode::Auto)).unwrap();
    assert_eq!(f.mode, ForecastMode::Auto);
    assert_eq!(f.first_prod_month, "2023-01");
    assert_eq!(f.t_start, 31);
    let modelled = stream_rate(&f.oil, f64::from(f.t_start) + 0.5);
    let truth = arps_rate(500.0, 0.6, 0.9, 31.0);
    assert!((modelled - truth).abs() / truth < 0.2, "{modelled} {truth}");
    let di = arps_of(Some(&f.oil)).p.di;
    assert!(di > 0.1 && di < 2.0);
}
#[test]
fn an_override_changes_the_decline_but_holds_todays_rate_and_a_qi_override_sets_it() {
    let auto = build_forecast(&fc_input(hist30(false), ForecastMode::Auto)).unwrap();
    let rate0 = stream_rate(&auto.oil, f64::from(auto.t_start) + 0.5);
    let mut i = fc_input(hist30(false), ForecastMode::Manual);
    i.oil_override = Some(PartialArps {
        di: Some(0.08),
        ..PartialArps::default()
    });
    let shallow = build_forecast(&i).unwrap();
    assert_eq!(shallow.mode, ForecastMode::Manual);
    let now = stream_rate(&shallow.oil, f64::from(shallow.t_start) + 0.5);
    assert!((now - rate0).abs() / rate0 < 0.05);
    assert_eq!(arps_of(Some(&shallow.oil)).p.di, 0.08);
    assert!(
        stream_rate(&shallow.oil, f64::from(shallow.t_start) + 12.0)
            > stream_rate(&auto.oil, f64::from(auto.t_start) + 12.0)
    );
    let mut i = fc_input(hist30(false), ForecastMode::Manual);
    i.oil_override = Some(PartialArps {
        qi: Some(42.0),
        ..PartialArps::default()
    });
    let pinned = build_forecast(&i).unwrap();
    assert!((stream_rate(&pinned.oil, f64::from(pinned.t_start) + 0.5) - 42.0).abs() < 1.5);
}
#[test]
fn a_type_curve_forecast_starts_at_first_production_and_ignores_history() {
    let f = build_forecast(&ForecastInput {
        as_of: "2026-01-01".to_string(),
        mode: ForecastMode::TypeCurve,
        type_curve: Some((ar(600.0, 1.5, 1.1, 0.07), ar(1200.0, 1.5, 1.1, 0.07))),
        start_month: Some("2026-07".to_string()),
        ..ForecastInput::default()
    })
    .unwrap();
    assert_eq!(f.mode, ForecastMode::TypeCurve);
    assert_eq!(f.t_start, 0);
    assert!((stream_rate(&f.oil, 0.0) - 600.0).abs() < 1.0);
    assert!(stream_rate(&f.oil, 12.0) < 600.0 * 0.7);
}
fn old_case(f: impl FnOnce(&mut CaseEconInput)) -> CaseEcon {
    let mut c = with(|c| {
        c.name = "TEST 1H".to_string();
        c.wi = 0.25;
        c.nri = 0.19;
        c.forecast = ForecastParams {
            oil: StreamModel::arps(ar(100.0, 0.3, 0.8, 0.06)),
            gas: StreamModel::arps(ar(200.0, 0.3, 0.8, 0.06)),
            t_start: 0,
            first_prod_month: "2026-09".to_string(),
            mode: ForecastMode::Manual,
            ..ForecastParams::default()
        };
        c.market = Market {
            oil_diff: -2.5,
            gas_diff: -1.0,
            ngl_pct_wti: 0.0,
            ngl_yield_bbl_per_mmcf: 0.0,
            ..market()
        };
        c.months = Some(480);
        c.loe_fixed = 6000.0;
        c.loe_var_boe = 1.5;
        c.overhead_per_month = 0.0;
        c.aro_usd = 80_000.0;
    });
    f(&mut c);
    run(&c)
}
#[test]
fn run_case_produces_monthly_economics_reserves_and_pv_at_every_rate() {
    let e = old_case(|_| {});
    assert!(e.rows.len() > 12);
    let r0 = &e.rows[0];
    assert!(r0.oil > 2500.0 && r0.oil < 3200.0, "{}", r0.oil);
    near(r0.oil_price, 70.0 - 2.5 - 1.0, 0.01);
    near(
        r0.gross_rev,
        (r0.oil * r0.oil_price + r0.gas * r0.gas_price) * 0.19,
        1.0,
    );
    near(r0.loe, (6000.0 + 1.5 * (r0.oil + r0.gas / 6.0)) * 0.25, 1.0);
    for rt in RATES {
        assert!(e.pv[&(js_round(rt * 100.0) as u32)].is_finite());
    }
    assert!(e.pv[&0] > e.pv[&10]);
    assert!(e.pv[&10] > e.pv[&20]);
    near(e.pv[&0], e.net_cf, 1.0);
    near(e.net.oil, e.gross.oil * 0.19, 1.0);
}
#[test]
fn a_working_interest_stops_at_the_limit_and_books_plugging_cost() {
    let e = old_case(|c| c.loe_fixed = 40_000.0);
    assert!(e.economic_limit_hit);
    near(e.aro, 20_000.0, 1.0);
    assert!(e.life_months < 240);
    let royalty = old_case(|c| {
        c.wi = 0.0;
        c.nri = 0.02;
        c.loe_fixed = 40_000.0;
    });
    assert_eq!((royalty.loe, royalty.aro), (0.0, 0.0));
}
#[test]
fn capex_lands_in_its_month_at_our_working_interest() {
    let e = old_case(|c| c.capex = vec![capex("2026-11", 400_000.0)]);
    near(row_at(&e, "2026-11").capex, 100_000.0, 1.0);
    assert_eq!(e.capex, 100_000.0);
}
#[test]
fn an_undeveloped_case_waits_for_its_start_month() {
    let e = old_case(|c| {
        c.category = "PUD".to_string();
        c.start_month = Some("2027-09".to_string());
        c.capex = vec![capex("2027-03", 1_000_000.0)];
    });
    assert_eq!(row_at(&e, "2026-10").oil, 0.0);
    assert!(row_at(&e, "2027-09").oil > 0.0);
    assert!(row_at(&e, "2027-03").capex > 0.0);
}
#[test]
fn price_at_holds_flat_beyond_the_deck_unless_an_extension_escalates_it() {
    let d = [
        PricePoint {
            month: "2026-01".to_string(),
            wti: 60.0,
            hh: 3.0,
        },
        PricePoint {
            month: "2026-02".to_string(),
            wti: 61.0,
            hh: 3.1,
        },
    ];
    assert_eq!(price_at(&d, "2030-02", None).unwrap().0, 61.0);
    let p = price_at(
        &d,
        "2027-02",
        Some(DeckExtend {
            oil_pct: Some(0.1),
            gas_pct: Some(0.0),
        }),
    )
    .unwrap();
    near(p.0, 61.0 * 1.1, 1e-9);
    assert_eq!(p.1, 3.1);
    assert_eq!(price_at(&d, "2025-06", None).unwrap().0, 60.0);
}

// ---------- ruling 69's new tests ----------

#[test]
fn ruling_69_shut_in_months_do_not_shift_the_fit() {
    let truth = ar(500.0, 0.8, 0.9, 0.06);
    let months: Vec<StreamMonth> = months_from("2024-01", 30)
        .iter()
        .enumerate()
        .map(|(t, m)| StreamMonth {
            t: t as i32,
            month: m.clone(),
            vol: rate_at(&truth, t as f64 + 0.5) * 30.0,
            days_on: 30.0,
        })
        .collect();
    let opts = StreamOpts {
        dmin: 0.06,
        anchor_months: 3,
        b_max: 2.0,
        window: None,
        form: None,
    };
    let whole = fit_stream(&months, &opts).unwrap();
    let gapped: Vec<StreamMonth> = months
        .iter()
        .filter(|m| m.t < 10 || m.t >= 16)
        .cloned()
        .collect();
    let fit = fit_stream(&gapped, &opts).unwrap();
    assert!(!fit.refused && !whole.refused);
    let (a, b) = (rate_at(&fit.p, 29.0), rate_at(&whole.p, 29.0));
    assert!((a - b).abs() / b < 0.05, "{a} {b}");
}
#[test]
fn ruling_69_b_of_one_or_more_with_dmin_zero_is_refused() {
    assert!(!arps_problems(&ar(100.0, 0.5, 1.0, 0.0), &DEFAULT_KNOBS).is_empty());
    assert!(!arps_problems(&ar(100.0, 0.5, 1.4, 0.0), &DEFAULT_KNOBS).is_empty());
    assert!(arps_problems(&ar(100.0, 0.5, 0.8, 0.06), &DEFAULT_KNOBS).is_empty());
    let bad = with(|c| c.forecast.oil = StreamModel::arps(ar(100.0, 0.5, 1.2, 0.0)));
    assert!(run_case(&bad).is_err());
}
#[test]
fn ruling_69_a_royalty_with_a_capex_row_pays_nothing() {
    let e = run(&with(|c| {
        c.interest_type = "royalty".to_string();
        c.wi = 0.0;
        c.nri = 0.02;
        c.capex = vec![capex("2026-11", 1_000_000.0)];
    }));
    assert_eq!((e.capex, e.loe, e.aro), (0.0, 0.0, 0.0));
}
#[test]
fn ruling_69_ngl_is_taxed_at_its_own_rate_and_says_so_when_it_falls_back() {
    let own = run(&with(|c| {
        c.sev_tax_ngl_pct = Some(0.01);
        c.sev_tax_oil_pct = Some(0.1);
        c.months = Some(2);
    }));
    let fallback = run(&with(|c| {
        c.sev_tax_oil_pct = Some(0.1);
        c.months = Some(2);
    }));
    assert!(own.rows[0].taxes < fallback.rows[0].taxes);
    let noted = run(&with(|c| c.months = Some(2)));
    assert!(
        noted
            .warnings
            .iter()
            .any(|w| w.contains("NGL at the oil rate"))
    );
}
#[test]
fn ruling_69_lease_end_on_an_orri_ends_revenue_and_an_orri_with_none_warns() {
    let orri = |list: Vec<OwnershipStep>| {
        run(&with(|c| {
            c.interest_type = "orri".to_string();
            c.wi = 0.0;
            c.nri = 0.02;
            c.ownership = steps(list);
            c.months = Some(60);
        }))
    };
    let ended = orri(vec![
        step(Trigger::Start, 0.0, Some(0.02)),
        dated(Trigger::LeaseEnd, "2027-06", 0.0, 0.0),
    ]);
    assert!(
        ended
            .rows
            .iter()
            .filter(|r| r.month.as_str() >= "2027-06")
            .all(|r| r.gross_rev == 0.0)
    );
    assert!(ended.rows.iter().any(|r| r.gross_rev > 0.0));
    let says_lease_end = |w: &str| w.to_lowercase().contains("lease end");
    assert!(!ended.warnings.iter().any(|w| says_lease_end(w)));
    let open = orri(vec![step(Trigger::Start, 0.0, Some(0.02))]);
    assert!(open.warnings.iter().any(|w| says_lease_end(w)));
}

// ---------- analysis ----------

fn ainput(id: &str, qi: f64) -> CaseEconInput {
    CaseEconInput {
        id: id.to_string(),
        name: id.to_string(),
        category: "PDP".to_string(),
        interest_type: "nonop_wi".to_string(),
        wi: 0.5,
        nri: 0.4,
        forecast: ForecastParams {
            oil: StreamModel::arps(ar(qi, 0.5, 0.8, 0.06)),
            gas: StreamModel::arps(ar(qi * 2.0, 0.5, 0.8, 0.06)),
            t_start: 12,
            first_prod_month: "2024-07".to_string(),
            mode: ForecastMode::Auto,
            has_history: true,
            ..ForecastParams::default()
        },
        market: Market {
            ngl_pct_wti: 0.0,
            ngl_yield_bbl_per_mmcf: 0.0,
            water_disposal_per_bbl: None,
            ..market()
        },
        deck: deck("2025-06"),
        as_of: "2025-07-01".to_string(),
        months: Some(120),
        loe_fixed: 2500.0,
        loe_var_boe: 1.0,
        aro_usd: 60_000.0,
        ..CaseEconInput::default()
    }
}
fn book_case(id: &str, qi: f64) -> BookCase {
    BookCase {
        id: id.to_string(),
        name: id.to_string(),
        lease: Some("Lease A".to_string()),
        group_id: None,
        attrs: BTreeMap::new(),
        input: ainput(id, qi),
    }
}
fn the_book() -> Vec<BookCase> {
    vec![
        book_case("A-1", 300.0),
        book_case("A-2", 200.0),
        book_case("B-1", 150.0),
    ]
}
fn opts<'a>(cases: &'a [BookCase], groups: &'a [GroupSpec]) -> ReportOpts<'a> {
    ReportOpts {
        as_of: "2025-07-01".to_string(),
        cases,
        groups,
        ..ReportOpts::default()
    }
}
fn scope() -> Scope {
    [
        ("pv10", 1_000_000.0),
        ("capex", 250_000.0),
        ("netBoe", 50_000.0),
        ("revenue", 4_000_000.0),
        ("taxes", 300_000.0),
        ("loe", 900_000.0),
    ]
    .iter()
    .map(|(k, v)| ((*k).to_string(), *v))
    .collect()
}
#[test]
fn the_metric_evaluator_does_arithmetic_and_refuses_everything_else() {
    let s = scope();
    let v = |x: &str| evaluate_metric(x, &s).value;
    let e = |x: &str| evaluate_metric(x, &s).error.unwrap_or_default();
    assert_eq!(v("pv10 / capex"), Some(4.0));
    assert_eq!(v("(revenue - taxes - loe) / netBoe"), Some(56.0));
    assert_eq!(v("2 ^ 3 + 1"), Some(9.0));
    assert_eq!(v("round(pv10 / netBoe, 1)"), Some(20.0));
    assert_eq!(v("min(1, 2) + max(3, 4)"), Some(5.0));
    assert_eq!(v("if(pv10 > capex, 1, 0)"), Some(1.0));
    assert_eq!(v("-pv10 / capex"), Some(-4.0));
    assert_eq!(v("1e6 / 1000"), Some(1000.0));
    assert_eq!(v("pv10 / 0"), Some(0.0));
    assert_eq!(v("safediv(pv10, 0, -1)"), Some(-1.0));
    let refused = e("process.exit(1)");
    assert!(refused.contains("Unknown field") || refused.contains("Unknown function"));
    assert!(e("pv10 + notAField").contains("Unknown field \"notAField\""));
    assert!(e("pv10 +").contains("Unexpected end"));
    assert!(e("pv10 ) capex").contains("trailing input"));
    assert!(e("").contains("empty"));
    assert!(e("round()").contains("takes 1–2 argument"));
    assert!(validate_metric("pv10 / capex", &["pv10", "capex"]).ok);
    assert!(!validate_metric("pv10 / nope", &["pv10"]).ok);
}
#[test]
fn a_metric_nested_past_the_limit_is_refused_not_overflowed() {
    // New here: the reference recurses unbounded; a stored expression must not be able to kill the run.
    let deep = format!("{}1{}", "(".repeat(5000), ")".repeat(5000));
    assert!(evaluate_metric(&deep, &scope()).error.is_some());
}
#[test]
fn describe_adjust_and_the_tornado_rank() {
    assert_eq!(
        describe_adjust(&Adjust::of(AdjustKey::DelayMonths, 12.0)),
        "+12 mo"
    );
    let vars = vec![
        SensitivityVar {
            key: "oil".to_string(),
            label: "Oil price".to_string(),
            low: Adjust::of(AdjustKey::OilPriceMult, 0.8),
            high: Adjust::of(AdjustKey::OilPriceMult, 1.2),
            low_label: "-20%".to_string(),
            high_label: "+20%".to_string(),
            enabled: true,
        },
        SensitivityVar {
            key: "loe".to_string(),
            label: "LOE".to_string(),
            low: Adjust::of(AdjustKey::LoeMult, 0.9),
            high: Adjust::of(AdjustKey::LoeMult, 1.1),
            low_label: "-10%".to_string(),
            high_label: "+10%".to_string(),
            enabled: true,
        },
    ];
    let bk = the_book();
    let t = tornado(&bk, &[], None, &vars).unwrap();
    let oil = t.rows.iter().find(|r| r.label == "Oil price").unwrap();
    assert!(oil.high > oil.base && oil.low < oil.base);
    assert!(t.rows.windows(2).all(|w| w[0].swing >= w[1].swing));
}
#[test]
fn sec_pricing_is_a_twelve_month_average_and_refuses_under_twelve_months() {
    let hist: Vec<PricePoint> = (0..14)
        .map(|i| PricePoint {
            month: add_months("2024-05", i),
            wti: 60.0 + f64::from(i),
            hh: 3.0,
        })
        .collect();
    let d = sec_deck(&hist, "2025-07-01").unwrap();
    assert_eq!(d.months.len(), 12);
    assert_eq!(d.months.last().unwrap(), "2025-06");
    near(d.wti, 60.0 + (2.0 + 13.0) / 2.0, 1e-9);
    assert_eq!(
        sec_deck(&hist[..6], "2025-07-01").unwrap_err().code,
        "sec_needs_twelve_months"
    );
}
fn battery() -> GroupSpec {
    GroupSpec {
        id: "g".to_string(),
        name: "Battery".to_string(),
        shared_fixed_per_month: 3000.0,
        allocation: Allocation::Boe,
        consecutive_months: 3,
        aro_usd: 100_000.0,
        cost_esc_pct: None,
        cut_max: false,
    }
}
#[test]
fn group_economics_allocate_shared_cost_and_the_lease_dies_together() {
    let strong = ainput("G-strong", 400.0);
    let mut weak = ainput("G-weak", 6.0);
    weak.loe_fixed = 4000.0;
    let (a0, a1) = (run(&strong), run(&weak));
    assert!(a1.economic_limit_hit);
    assert!(a1.life_months < a0.life_months);
    let ge = run_group(&[strong, weak], &battery()).unwrap();
    assert_eq!(ge.members.len(), 2);
    assert!(ge.shared_cost_total > 0.0);
    assert_eq!(ge.members[0].life_months, ge.members[1].life_months);
    assert!(ge.members[1].life_months > a1.life_months);
    assert!(ge.members[0].pv10() < a0.pv10());
    let mut s = book_case("s", 400.0);
    s.group_id = Some("g".to_string());
    let mut w = book_case("w", 6.0);
    w.group_id = Some("g".to_string());
    w.input.loe_fixed = 4000.0;
    let cases = [s, w];
    let spec = [battery()];
    let plain: Vec<BookCase> = cases
        .iter()
        .cloned()
        .map(|mut c| {
            c.group_id = None;
            c
        })
        .collect();
    let plain = run_report(opts(&plain, &[])).unwrap();
    let grouped = run_report(opts(&cases, &spec)).unwrap();
    assert!(grouped.aggregate.totals.pv[&10] < plain.aggregate.totals.pv[&10]);
    assert!(
        grouped
            .cases
            .iter()
            .all(|c| c.group.as_deref() == Some("Battery"))
    );
}

// ---------- Monte Carlo (ruling 64) ----------

fn var(key: &str, dist: Dist, low: f64, high: f64) -> McVar {
    McVar {
        key: key.to_string(),
        dist,
        low,
        high,
        mode: None,
        scope: None,
    }
}
fn small_mc() -> McConfig {
    McConfig {
        iterations: 60.0,
        seed: 3.0,
        ..mc_default()
    }
}
#[test]
fn cholesky_marginals_and_the_correlation_are_right() {
    let (l, shrink) = cholesky(&[vec![1.0, 0.6], vec![0.6, 1.0]]).unwrap();
    assert_eq!(shrink, 0.0);
    near(l[1][0], 0.6, 1e-9);
    near(l[1][1], (1.0f64 - 0.36).sqrt(), 1e-9);
    near(
        marginal(&var("oilPriceMult", Dist::Normal, 0.8, 1.2), 0.0),
        1.0,
        1e-9,
    );
    near(
        marginal(
            &var("oilPriceMult", Dist::Lognormal, 0.8, 1.25),
            1.2815515655446004,
        ),
        1.25,
        1e-6,
    );
    assert!(spearman(&[1.0, 2.0, 3.0, 4.0], &[10.0, 20.0, 30.0, 40.0]) > 0.99);
}
#[test]
fn the_probabilistic_run_is_reproducible_ordered_and_reads_the_correlations() {
    let bk = the_book();
    let a = monte_carlo(&bk, &[], None, &small_mc(), 2000).unwrap();
    let b = monte_carlo(&bk, &[], None, &small_mc(), 2000).unwrap();
    let other = McConfig {
        seed: 4.0,
        ..small_mc()
    };
    let c = monte_carlo(&bk, &[], None, &other, 2000).unwrap();
    assert_eq!(a.metrics.pv10.p50, b.metrics.pv10.p50);
    assert_eq!(a.metrics.pv10.sd, b.metrics.pv10.sd);
    assert_ne!(a.metrics.pv10.p50, c.metrics.pv10.p50);
    let m = &a.metrics.pv10;
    assert!(m.p90 <= m.p50 && m.p50 <= m.p10);
    assert!(m.min <= m.p90 && m.p10 <= m.max);
    assert_eq!(a.histogram.iter().map(|h| h.n).sum::<usize>(), 60);
    assert_eq!(a.drivers[0].label, "Oil price");
    assert!(
        a.drivers
            .iter()
            .find(|d| d.label == "Oil price")
            .unwrap()
            .rank_corr
            > 0.5
    );
    assert_eq!((a.iterations, a.cases), (60.0, 3));
}
#[test]
fn ruling_69_case_scoped_monte_carlo_is_narrower_than_portfolio_scoped() {
    let wells: Vec<BookCase> = (0..12)
        .map(|i| book_case(&format!("W-{i}"), 200.0))
        .collect();
    let sd = |scope: McScope| {
        let cfg = McConfig {
            iterations: 120.0,
            seed: 11.0,
            correlations: vec![],
            vars: vec![McVar {
                scope: Some(scope),
                ..var("volumeMult", Dist::Lognormal, 0.7, 1.3)
            }],
        };
        monte_carlo(&wells, &[], None, &cfg, 2000)
            .unwrap()
            .metrics
            .pv10
            .sd
    };
    let (c, p) = (sd(McScope::Case), sd(McScope::Portfolio));
    assert!(c < p * 0.6, "{c} {p}");
}
#[test]
fn ruling_69_a_negative_multiplier_draw_is_clamped_to_zero_and_counted() {
    let cfg = McConfig {
        iterations: 100.0,
        seed: 5.0,
        correlations: vec![],
        vars: vec![var("loeMult", Dist::Normal, -1.0, 1.0)],
    };
    let r = monte_carlo(&the_book()[..1], &[], None, &cfg, 2000).unwrap();
    assert!(r.clamped > 0);
}
#[test]
fn ruling_69_the_base_equals_the_report_with_groups_on() {
    let mut s = book_case("s", 400.0);
    s.group_id = Some("g".to_string());
    let mut w = book_case("w", 40.0);
    w.group_id = Some("g".to_string());
    let cases = [s, w, book_case("x", 150.0)];
    let spec = [battery()];
    let report = run_report(opts(&cases, &spec)).unwrap();
    let cfg = McConfig {
        iterations: 20.0,
        ..small_mc()
    };
    let mc = monte_carlo(&cases, &spec, None, &cfg, 2000).unwrap();
    near(mc.metrics.pv10.base, report.aggregate.totals.pv[&10], 1e-6);
}
#[test]
fn ruling_64_a_bad_configuration_is_refused_not_silently_run() {
    let p = |c: McConfig| mc_problems(&c, 2000);
    let d = mc_default;
    assert!(p(d()).is_empty());
    assert!(
        !p(McConfig {
            iterations: 5.0,
            ..d()
        })
        .is_empty()
    );
    assert!(
        !p(McConfig {
            iterations: 5000.0,
            ..d()
        })
        .is_empty()
    );
    let only = |v: McVar| McConfig {
        vars: vec![v],
        correlations: vec![],
        ..d()
    };
    assert!(!p(only(var("oilPriceMult", Dist::Normal, 2.0, 1.0))).is_empty());
    assert!(!p(only(var("oilPriceMult", Dist::Lognormal, 0.0, 1.0))).is_empty());
    assert!(
        !p(only(McVar {
            mode: Some(3.0),
            ..var("capexMult", Dist::Triangular, 1.0, 2.0)
        }))
        .is_empty()
    );
    let rho = |a: &str, b: &str, rho: f64| McCorrelation {
        a: a.to_string(),
        b: b.to_string(),
        rho,
    };
    assert!(
        !p(McConfig {
            correlations: vec![rho("oilPriceMult", "gasPriceMult", 1.5)],
            ..d()
        })
        .is_empty()
    );
    assert!(
        !p(McConfig {
            correlations: vec![
                rho("oilPriceMult", "gasPriceMult", 0.5),
                rho("gasPriceMult", "oilPriceMult", 0.3)
            ],
            ..d()
        })
        .is_empty()
    );
    let cfg = McConfig {
        iterations: 5.0,
        ..d()
    };
    assert_eq!(
        monte_carlo(&the_book(), &[], None, &cfg, 2000)
            .unwrap_err()
            .code,
        "monte_carlo_config"
    );
}
#[test]
fn ruling_68_a_run_over_the_evaluation_limit_is_refused_before_it_starts() {
    let r = assert_evaluations(5000, 2000, 600, 2_000_000).unwrap_err();
    assert_eq!(r.code, "run_too_large");
    assert!(assert_evaluations(10, 100, 600, 2_000_000).is_ok());
}

// ---------- the roll ----------

fn line(id: &str, net_oil: f64, net_gas: f64) -> SavedLine {
    SavedLine {
        id: id.to_string(),
        name: id.to_string(),
        category: "PDP".to_string(),
        net_oil,
        net_gas,
        nri: 0.4,
    }
}
#[test]
fn the_reconciliation_ties_out_with_production_and_a_purchase() {
    let a = SavedReportLines {
        id: "R1".to_string(),
        name: "Mid-2025".to_string(),
        as_of: "2025-07-01".to_string(),
        lines: vec![
            line("A-1", 100_000.0, 200_000.0),
            line("A-2", 80_000.0, 160_000.0),
            line("B-1", 60_000.0, 120_000.0),
        ],
    };
    let b = SavedReportLines {
        id: "R2".to_string(),
        name: "Year-end 2025".to_string(),
        as_of: "2026-01-01".to_string(),
        lines: vec![
            line("A-1", 99_000.0, 190_000.0),
            line("A-2", 76_000.0, 160_000.0),
            line("B-1", 55_000.0, 110_000.0),
            line("Bought-1", 40_000.0, 90_000.0),
        ],
    };
    let seen = std::cell::RefCell::new(Vec::new());
    let rec = reconcile(
        &a,
        &b,
        &RollCtx {
            production_between: &|_, first, last| {
                seen.borrow_mut()
                    .push((first.to_string(), last.to_string()));
                (9000.0, 18_000.0)
            },
            case_info: &|id| RollCaseInfo {
                acquired_in_period: id == "Bought-1",
                ..RollCaseInfo::default()
            },
            boe_gas: None,
        },
    )
    .unwrap();
    assert_eq!(
        seen.borrow()[0],
        ("2025-08".to_string(), "2026-01".to_string())
    );
    assert!(rec.ties);
    let by = |k: RollKey| rec.lines.iter().find(|l| l.key == k).unwrap();
    assert!(by(RollKey::Production).oil < 0.0);
    for w in ["A-1", "A-2", "B-1"] {
        near(
            rec.detail.iter().find(|x| x.name == w).unwrap().prod_oil,
            3600.0,
            1e-6,
        );
    }
    assert_eq!(by(RollKey::Purchases).cases, 1.0);
    assert!(by(RollKey::Purchases).oil > 0.0);
    assert_eq!(by(RollKey::Sales).cases, 0.0);
    assert_eq!(
        rec.detail
            .iter()
            .find(|x| x.name == "Bought-1")
            .unwrap()
            .bucket,
        RollKey::Purchases
    );
    let back = reconcile(
        &b,
        &a,
        &RollCtx {
            production_between: &|_, _, _| (0.0, 0.0),
            case_info: &|_| RollCaseInfo::default(),
            boe_gas: None,
        },
    )
    .unwrap_err();
    assert_eq!(back.code, "roll_order");
}

// ---------- type curves ----------

fn well(id: &str, qi: f64, lateral_ft: Option<f64>, gap_at: Option<i32>) -> TypeCurveWell {
    let oil = ar(qi, 0.9, 0.9, 0.06);
    let gas = ar(qi * 2.0, 0.9, 0.9, 0.06);
    TypeCurveWell {
        id: id.to_string(),
        name: id.to_string(),
        lateral_ft,
        production: (0..36)
            .map(|t| {
                let on = Some(t) != gap_at;
                let x = f64::from(t) + 0.5;
                ProdMonth {
                    month: add_months("2023-01", t),
                    oil: if on { rate_at(&oil, x) * 30.0 } else { 0.0 },
                    gas: if on { rate_at(&gas, x) * 30.0 } else { 0.0 },
                    days: Some(30.0),
                    ..ProdMonth::default()
                }
            })
            .collect(),
    }
}
#[test]
fn a_type_curve_brackets_the_median_well_and_variance_tracks_against_it() {
    let wells = [
        well("TC-1", 400.0, Some(10000.0), None),
        well("TC-2", 300.0, Some(10000.0), None),
        well("TC-3", 200.0, Some(5000.0), None),
    ];
    let peak = DeriveOpts {
        align_to: Some(AlignTo::Peak),
        ..DeriveOpts::default()
    };
    let der = derive_type_curve(&wells, peak).unwrap();
    assert_eq!(der.wells, 3);
    assert!(der.p10.0.qi > der.p50.0.qi && der.p50.0.qi > der.p90.0.qi);
    assert!(
        (der.p50.0.qi - 300.0).abs() / 300.0 < 0.15,
        "{}",
        der.p50.0.qi
    );
    let norm = derive_type_curve(
        &wells,
        DeriveOpts {
            normalize_lateral_ft: Some(10000.0),
            ..peak
        },
    )
    .unwrap();
    assert!(norm.p50.0.qi > der.p50.0.qi);
    assert_eq!(
        norm.per_well
            .iter()
            .find(|w| w.name == "TC-3")
            .unwrap()
            .scale,
        2.0
    );
    let few = derive_type_curve(&wells[..2], DeriveOpts::default()).unwrap_err();
    assert!(few.message.contains("at least 3 wells"), "{}", few.message);
    let v = type_curve_variance(&wells[0].production, &der.p50.0, &der.p50.1).unwrap();
    assert!(v.variance_oil.unwrap() > 0.0);
}
#[test]
fn defect_25_a_shut_in_month_stays_a_gap_at_its_real_month() {
    let wells = [
        well("A", 300.0, None, Some(5)),
        well("B", 300.0, None, None),
        well("C", 300.0, None, None),
    ];
    let der = derive_type_curve(&wells, DeriveOpts::default()).unwrap();
    let a = der.per_well.iter().find(|w| w.id == "A").unwrap();
    assert_eq!(a.oil[5], None);
    assert!(a.oil[6].unwrap() > 0.0);
    assert_eq!(der.bands[5].n, 2);
    assert_eq!(der.bands[6].n, 3);
    let gappy = type_curve_variance(&wells[0].production, &der.p50.0, &der.p50.1).unwrap();
    let full = type_curve_variance(&wells[1].production, &der.p50.0, &der.p50.1).unwrap();
    assert!(gappy.variance_oil.unwrap() < full.variance_oil.unwrap());
    assert_eq!(gappy.months, 36);
}

// ---------- the budget and projects ----------

fn budget_row(id: &str, net_capex: f64, pv10: f64) -> BudgetRow {
    BudgetRow {
        id: id.to_string(),
        name: id.to_string(),
        kind: "recompletion".to_string(),
        status: "proposed".to_string(),
        case_name: Some("B-parent".to_string()),
        net_capex,
        pv10,
        risked_pv10: pv10,
        irr: Some(if pv10 > 0.0 { 0.6 } else { -0.1 }),
        pir: Some(pv10 / net_capex),
        payout_months: Some(12),
        risk: 1.0,
        ..BudgetRow::default()
    }
}
#[test]
fn the_capital_budget_ranks_funds_within_the_constraint_and_draws_the_cut_off() {
    let rows = vec![
        budget_row("Cheap and good", 200_000.0, 800_000.0),
        budget_row("Big and fine", 2_000_000.0, 2_400_000.0),
        budget_row("Waste of money", 800_000.0, -300_000.0),
    ];
    let b = capital_budget(rows.clone(), 600_000.0, RankBy::Pir);
    assert_eq!(b.rows[0].name, "Cheap and good");
    assert!(b.rows[0].funded);
    assert!(
        !b.rows
            .iter()
            .find(|r| r.name == "Big and fine")
            .unwrap()
            .funded
    );
    assert!(
        !b.rows
            .iter()
            .find(|r| r.name == "Waste of money")
            .unwrap()
            .funded
    );
    assert!(b.cutoff.is_some() && b.rows.iter().any(|r| r.marginal));
    assert_eq!(b.funded.count, 1);
    assert!(b.funded.capex <= 600_000.0);
    let wide = capital_budget(rows, 5_000_000.0, RankBy::Pv10);
    assert_eq!(wide.rows[0].name, "Big and fine");
    assert_eq!(wide.funded.count, 2);
}
#[test]
fn a_project_is_valued_alone_at_the_parents_interest_and_risk_discounts_its_capital() {
    let p = ProjectInput {
        id: "P".to_string(),
        name: "Recomplete".to_string(),
        kind: "recompletion".to_string(),
        status: "proposed".to_string(),
        category: "PDNP".to_string(),
        capex_usd: 200_000.0,
        start_month: "2025-09".to_string(),
        months_to_first_prod: 1,
        risk: 0.7,
        wi: None,
        nri: None,
        oil: ar(120.0, 0.5, 0.8, 0.06),
        gas: ar(240.0, 0.5, 0.8, 0.06),
        loe_delta_month: 0.0,
        aro_delta_usd: 0.0,
        arrest_pct: 0.0,
    };
    let r = evaluate_project(&p, &ainput("parent", 100.0)).unwrap();
    assert_eq!(r.net_capex, 100_000.0);
    near(r.risked_pv10, r.econ.pv10() * 0.7 - 0.3 * 100_000.0, 1e-6);
    assert!(r.pir.unwrap() > 0.0);
}
#[test]
fn evaluate_book_runs_a_grouped_member_once_and_a_loner_alone() {
    let m = evaluate_book(&the_book(), &[], &|_| None).unwrap();
    assert_eq!(m.len(), 3);
    near(m["A-1"].pv10(), run(&ainput("A-1", 300.0)).pv10(), 1e-6);
}
#[test]
fn the_report_carries_risk_weights_and_the_standardized_measure() {
    let bk = the_book();
    let weights: BTreeMap<String, f64> = [("PDP".to_string(), 0.5)].into_iter().collect();
    let r = run_report(ReportOpts {
        risk_weights: Some(&weights),
        ..opts(&bk, &[])
    })
    .unwrap();
    near(r.risked_pv10, r.aggregate.totals.pv[&10] * 0.5, 1e-6);
    near(
        r.standardized_measure_analysis.standardized_measure,
        r.aggregate.totals.at_pv[&10],
        1e-6,
    );
}

// ---------- parsing ----------

#[test]
fn parse_month_understands_the_formats_operators_actually_send() {
    for (input, want) in [
        ("2025-03", "2025-03"),
        ("2025-03-15", "2025-03"),
        ("3/15/2025", "2025-03"),
        ("03/2025", "2025-03"),
        ("202503", "2025-03"),
        ("Mar-25", "2025-03"),
        ("MARCH 2025", "2025-03"),
        ("15-Mar-2025", "2025-03"),
        ("45731", "2025-03"),
    ] {
        assert_eq!(parse_month(input).as_deref(), Some(want), "{input}");
    }
    assert_eq!(parse_month(""), None);
    assert_eq!(parse_month("not a date"), None);
}
#[test]
fn num_and_clean_api_handle_accounting_formats() {
    assert_eq!(num("$1,234.50"), 1234.5);
    assert_eq!(num("(500)"), -500.0);
    assert_eq!(num("-"), 0.0);
    assert_eq!(num(""), 0.0);
    assert_eq!(clean_api("42-329-41234"), "4232941234");
    assert_eq!(clean_api("42329412340000"), "42329412340000");
    assert_eq!(clean_api("n/a"), "");
}
const WIDE: &str = "Owner,API Number,Well Name,Lease,Operator,Prod Month,Oil (bbl),Gas (mcf),Gross Revenue,Severance Tax,LOE,Latitude,Longitude,WI,NRI\nFifth Meridian,42-329-41234,HENSLEY 1H,HENSLEY UNIT,Diamondback,2025-01,1200,2400,90000,5940,9100,31.98,-102.11,0.05,0.039\nFifth Meridian,42-329-41234,HENSLEY 1H,HENSLEY UNIT,Diamondback,2025-02,1150,2300,86000,5676,8800,31.98,-102.11,0.05,0.039";
const LIMITS: ImportLimits = ImportLimits {
    max_rows: 100_000,
    max_bytes: 26_214_400,
};
#[test]
fn detect_columns_maps_a_wide_statement_and_extract_normalises_it() {
    let rows = parse_csv(WIDE, None);
    let det = detect_columns(&rows);
    assert_eq!(det.layout, Layout::Wide);
    assert!(det.confidence >= 0.8);
    assert_eq!(det.mapping["oil"], 6);
    assert_eq!(det.mapping["gas"], 7);
    assert_eq!(det.mapping["loe"], 10);
    assert_eq!(det.mapping["month"], 5);
    let ex = extract(&rows, &det);
    assert_eq!((ex.production.len(), ex.costs.len()), (2, 2));
    assert_eq!(ex.production[0].oil, 1200.0);
    assert_eq!(ex.costs[0].loe, 9100.0);
    assert_eq!(ex.costs[0].taxes, 5940.0);
    assert_eq!(ex.keys.len(), 1);
    assert_eq!(ex.keys[0].api, "4232941234");
    assert_eq!(ex.keys[0].lat, Some(31.98));
    assert_eq!(ex.keys[0].wi, Some(0.05));
}
#[test]
fn detect_columns_handles_a_jib_long_description_layout() {
    let csv = "Lease,Operator,Service Month,Description,Amount\nBOONE LEASE,Fifth Meridian Operating,2025-01,Pumper / contract labor,1450\nBOONE LEASE,Fifth Meridian Operating,2025-01,Severance tax,1900\nBOONE LEASE,Fifth Meridian Operating,2025-01,Workover - rod pump,18500\nBOONE LEASE,Fifth Meridian Operating,2025-02,Electricity,980";
    let rows = parse_csv(csv, None);
    let det = detect_columns(&rows);
    assert_eq!(det.layout, Layout::LongDescription);
    let ex = extract(&rows, &det);
    let jan = ex.costs.iter().find(|c| c.month == "2025-01").unwrap();
    assert_eq!((jan.loe, jan.taxes, jan.capex), (1450.0, 1900.0, 18500.0));
    assert_eq!(
        ex.costs.iter().find(|c| c.month == "2025-02").unwrap().loe,
        980.0
    );
}
#[test]
fn detect_columns_handles_a_long_by_product_layout() {
    let csv = "Well,API,Prod Date,Product,Volume,Value\nWILDCAT 1,3505124418,2025-01,OIL,900,63000\nWILDCAT 1,3505124418,2025-01,GAS,2800,6700";
    let rows = parse_csv(csv, None);
    let det = detect_columns(&rows);
    assert_eq!(det.layout, Layout::LongProduct);
    let ex = extract(&rows, &det);
    let p = ex.production.iter().find(|x| x.month == "2025-01").unwrap();
    assert_eq!((p.oil, p.gas), (900.0, 2800.0));
}
#[test]
fn vendor_hints_name_the_party_whose_file_it_is() {
    let h = |v: &[&str]| vendor_hint(&v.iter().map(|s| (*s).to_string()).collect::<Vec<_>>());
    assert_eq!(h(&["PROPNUM", "P_DATE", "OIL"]), Some("ARIES"));
    assert_eq!(h(&["Case Name", "Oil"]), Some("Case table"));
    assert_eq!(h(&["Lease", "Oil"]), None);
}
#[test]
fn a_clear_file_is_ready_an_unclear_one_needs_a_mapping_an_empty_one_fails() {
    assert_eq!(
        analyze_text(WIDE, LIMITS, &|_| None).status,
        ImportStatus::Ready
    );
    assert_eq!(
        analyze_text("alpha,beta,gamma\n1,2,3", LIMITS, &|_| None).status,
        ImportStatus::NeedsMapping
    );
    let empty = analyze_text("", LIMITS, &|_| None);
    assert_eq!(empty.status, ImportStatus::Failed);
    assert!(empty.reason.is_some());
}
#[test]
fn ruling_69_an_import_over_the_row_limit_is_refused_whole() {
    let mut text = "Well,Prod Month,Oil,Gas".to_string();
    for i in 0..50 {
        text.push_str(&format!("\nW,{},1,2", add_months("2020-01", i)));
    }
    let r = analyze_text(
        &text,
        ImportLimits {
            max_rows: 10,
            ..LIMITS
        },
        &|_| None,
    );
    assert_eq!(r.status, ImportStatus::Failed);
    assert!(r.reason.as_deref().unwrap().contains("Refused whole"));
    assert!(r.extracted.is_none());
    let big = analyze_text(
        &"x".repeat(100),
        ImportLimits {
            max_bytes: 10,
            ..LIMITS
        },
        &|_| None,
    );
    assert_eq!(big.status, ImportStatus::Failed);
    assert!(big.reason.as_deref().unwrap().contains("Refused whole"));
}
#[test]
fn a_remembered_mapping_makes_a_file_with_the_same_signature_ready() {
    let file = "alpha,beta,gamma\n2025-01,1,2";
    let det = detect_columns(&parse_csv(file, None));
    let r = analyze_text(file, LIMITS, &|sig| {
        (sig == det.signature).then(|| Remembered {
            mapping: [
                ("month".to_string(), 0),
                ("oil".to_string(), 1),
                ("gas".to_string(), 2),
            ]
            .into_iter()
            .collect(),
            layout: Layout::Wide,
            header_row: 0,
        })
    });
    assert_eq!(r.status, ImportStatus::Ready);
    assert_eq!(r.extracted.unwrap().production[0].oil, 1.0);
}
#[test]
fn matching_goes_by_api_then_lease_number_then_name() {
    let cases = [
        MatchCase {
            id: "1",
            api: Some("4232941234"),
            lease_no: Some("L-9"),
            name: "Hensley 1H",
        },
        MatchCase {
            id: "2",
            api: None,
            lease_no: Some("L-7"),
            name: "Boone",
        },
        MatchCase {
            id: "3",
            api: None,
            lease_no: None,
            name: "Wildcat",
        },
    ];
    let id = |api: &str, no: &str, well: &str| match_case(api, no, well, "", &cases).map(|c| c.id);
    assert_eq!(id("4232941234", "L-7", "Wildcat"), Some("1"));
    assert_eq!(id("", "L-7", "Wildcat"), Some("2"));
    assert_eq!(id("", "", "wildcat"), Some("3"));
    assert_eq!(id("", "", "nope"), None);
}
#[test]
fn defect_27_a_new_case_without_an_nri_or_a_category_is_not_silently_usable() {
    let key = |nri: Option<f64>, category: Option<&str>| RecKey {
        well: "W".to_string(),
        nri,
        category: category.map(str::to_string),
        ..RecKey::default()
    };
    assert_eq!(
        new_case_problems(&key(Some(0.4), Some("PDP")), None).len(),
        0
    );
    assert_eq!(new_case_problems(&key(None, Some("PDP")), None).len(), 1);
    assert_eq!(
        new_case_problems(&key(Some(0.4), Some("XYZ")), None).len(),
        1
    );
    assert_eq!(
        new_case_problems(&key(Some(0.4), None), Some("PUD")).len(),
        0
    );
}

// ---------- exports (ruling 67, defect 28) ----------

#[test]
fn ruling_69_text_cells_that_could_run_are_escaped_and_a_negative_stays_a_number() {
    let t = |s: &str| csv_cell(&Cell::Text(s.to_string()));
    assert_eq!(t("=SUM(A1:A9)"), "'=SUM(A1:A9)");
    assert_eq!(t("+1"), "'+1");
    assert_eq!(t("-x"), "'-x");
    assert_eq!(t("@cmd"), "'@cmd");
    assert_eq!(csv_cell(&Cell::Num(-12.5)), "-12.5");
    assert_eq!(t("a,\"b\""), "\"a,\"\"b\"\"\"");
    assert_eq!(t(""), "");
}
fn einp(f: impl FnOnce(&mut CaseEconInput)) -> CaseEconInput {
    let mut c = CaseEconInput {
        id: "c".to_string(),
        name: "Case".to_string(),
        category: "PDP".to_string(),
        interest_type: "nonop_wi".to_string(),
        wi: 0.5,
        nri: 0.4,
        forecast: ForecastParams {
            oil: StreamModel::arps(ar(100.0, 0.5, 0.8, 0.06)),
            gas: StreamModel::arps(ar(200.0, 0.5, 0.8, 0.06)),
            t_start: 0,
            first_prod_month: "2025-07".to_string(),
            mode: ForecastMode::Auto,
            ..ForecastParams::default()
        },
        market: Market {
            oil_diff: -2.0,
            gas_diff: -0.5,
            btu_factor: 1.05,
            sev_tax_oil_pct: 0.046,
            sev_tax_gas_pct: 0.075,
            ad_val_pct: 0.02,
            ..Market::default()
        },
        deck: Arc::new(flat_deck("2025-06", 70.0, 3.5, 300)),
        as_of: "2025-06-01".to_string(),
        months: Some(60),
        loe_fixed: 2500.0,
        loe_var_boe: 1.0,
        capex: vec![CapexEntry {
            note: Some("Workover".to_string()),
            ..capex("2025-09", 100_000.0)
        }],
        aro_usd: 60_000.0,
        ..CaseEconInput::default()
    };
    f(&mut c);
    c
}
fn exp(input: CaseEconInput) -> ExportCase {
    ExportCase {
        propnum: "42329412340000".to_string(),
        name: input.name.clone(),
        lease: "Lease A".to_string(),
        api: "42329412340000".to_string(),
        state: "TX".to_string(),
        county: "Midland".to_string(),
        basin: "Permian".to_string(),
        category: input.category.clone(),
        interest: input.interest_type.clone(),
        econ: run(&input),
        input,
    }
}
#[test]
fn aries_and_case_table_exports_carry_the_forecast_the_report_valued_under_the_heading() {
    let a = aries_export(&[exp(einp(|_| {}))], "2025-06-01", "NAV deck");
    assert!(a.property.starts_with(REFUSAL_HEADING));
    assert!(a.economic.starts_with(REFUSAL_HEADING));
    assert!(a.readme.contains("Not a reserve estimate"));
    assert!(a.property.contains("PROPNUM,PROPNAME,LEASE"));
    assert!(a.property.contains("PV10_COMPANY_ANALYSIS"));
    assert!(a.economic.contains(",2,1,FME,START,07/2025"));
    assert!(a.economic.contains("ABAN,60 X M$"));
    let p = case_table_export(&[exp(einp(|_| {}))]);
    assert!(p.table.starts_with(REFUSAL_HEADING));
    assert!(p.table.contains("PV10_COMPANY_ANALYSIS,FLATTENED"));
    assert!(p.readme.contains("No case was flattened"));
}
#[test]
fn defect_28_segments_are_sequential_steps_are_dated_and_case_table_flags_flattening() {
    let segmented = || {
        einp(|c| {
            c.forecast.oil = StreamModel::Seg(SegmentedStream {
                end_months: None,
                segments: vec![
                    Segment {
                        kind: SegKind::Flat,
                        qi: Some(300.0),
                        months: Some(6.0),
                        ..Segment::default()
                    },
                    Segment {
                        kind: SegKind::Arps,
                        di: Some(0.5),
                        b: Some(0.5),
                        dmin: Some(0.06),
                        ..Segment::default()
                    },
                ],
                shift: None,
            });
            c.ownership = steps(vec![
                step(Trigger::Start, 1.0, Some(0.8)),
                dated(Trigger::Month, "2027-01", 0.5, 0.4),
            ]);
        })
    };
    let a = aries_export(&[exp(segmented())], "2025-06-01", "NAV deck");
    assert!(a.economic.contains("OIL,300 X B/D 6 MO FLAT 0"));
    assert!(a.economic.contains("OIL,300 X B/D LIFE B/0.5"));
    assert!(a.economic.contains("NET,1 0.8 X FRAC TO LIFE"));
    assert!(a.economic.contains("NET,0.5 0.4 X FRAC 01/2027 TO LIFE"));
    let p = case_table_export(&[exp(segmented())]);
    assert!(p.readme.contains("WARNING: 1 case"));
    assert!(p.table.lines().any(|l| l.ends_with(",Y")));
}
#[test]
fn a_third_partys_table_reads_back_in_the_form_the_export_writes() {
    let table = case_table_export(&[exp(einp(|_| {}))]).table;
    let rows = parse_csv(&table, None);
    let r = read_third_party_forecast(&rows[1..]).unwrap();
    assert_eq!(r[0].name, "Case");
    assert!(!r[0].flattened);
    assert!(r[0].qi_oil > 0.0);
    assert!(read_third_party_forecast(&[vec!["a".to_string(), "b".to_string()]]).is_err());
}

// ---------- Canadian Crown royalty (twin of the app's crown.ts) ----------

fn crown_spec(share: f64, allowance: f64) -> crown::CrownSpec {
    crown::CrownSpec {
        province: crown::CrownProvince::Ab,
        share,
        allowance_cad: allowance,
        prior_revenue_cad: Some(0.0),
        cad_per_usd: 1.37,
        sk: crown::SkParams {
            incentive_rate: 0.025,
            incentive_m3: 8000.0,
            min_rate: 0.05,
            max_rate: 0.35,
            low_price_cad_m3: 250.0,
            high_price_cad_m3: 700.0,
        },
    }
}

#[test]
fn crown_royalty_is_charged_with_the_taxes_and_lowers_net_volumes() {
    let without = run(&with(|c| c.interest_type = "wi".into()));
    let e = run(&with(|c| {
        c.interest_type = "wi".into();
        c.crown = Some(crown_spec(1.0, 0.0));
    }));
    let paid: f64 = e.rows.iter().map(|r| r.crown).sum();
    assert!(paid > 0.0);
    assert!(e.life_months <= without.life_months);
    for (a, b) in e
        .rows
        .iter()
        .zip(without.rows.iter())
        .take(e.rows.len() - 1)
    {
        near(b.net_cf - a.net_cf, a.crown, 1e-6);
        assert!(a.crown <= a.taxes + 1e-9);
    }
    assert!(e.net.boe < without.net.boe);
    // Before C* is reached the rate is a flat 5% of the Crown share's revenue.
    let pre = run(&with(|c| {
        c.interest_type = "wi".into();
        c.crown = Some(crown_spec(1.0, 1.0e12));
    }));
    let r = &pre.rows[0];
    near(
        r.crown,
        0.05 * r.wi * (r.oil * r.oil_price + r.gas * r.gas_price + r.ngl * r.ngl_price),
        1e-6,
    );
    // A Crown share of zero pays nothing.
    let free = run(&with(|c| {
        c.interest_type = "wi".into();
        c.crown = Some(crown_spec(0.0, 0.0));
    }));
    near(free.net_cf, without.net_cf, 1e-9);
}

#[test]
fn gas_shrink_processing_pop_and_ngl_fees() {
    let plain = run(&with(|c| c.interest_type = "wi".into()));
    let e = run(&with(|c| {
        c.interest_type = "wi".into();
        c.market.shrink_pct = Some(0.1);
    }));
    let (a, b) = (&plain.rows[0], &e.rows[0]);
    // NGL comes from wellhead gas, so shrink leaves it alone; sales gas is 10% less.
    near(b.ngl, a.ngl, 1e-9);
    near(b.gas, a.gas * 0.9, 1e-9);
    let fees = run(&with(|c| {
        c.interest_type = "wi".into();
        c.market.processing_per_mcf = Some(0.5);
        c.market.pop_pct = Some(0.85);
        c.market.ngl_tf_per_bbl = Some(4.0);
    }));
    let f = &fees.rows[0];
    let m = market();
    near(
        f.gas_price,
        ((f.hh + m.gas_diff) * m.btu_factor * 0.85 - m.gathering_per_mcf - 0.5).max(0.0),
        1e-9,
    );
    near(
        f.ngl_price,
        (f.wti * m.ngl_pct_wti * 0.85 - 4.0).max(0.0),
        1e-9,
    );
}
