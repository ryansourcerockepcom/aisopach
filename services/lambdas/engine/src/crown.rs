//! Canadian Crown royalty, month by month, charged inside `run_case` with the severance taxes so the
//! economic limit, groups, scenarios and every caller see cash flow after it. Twin of the app's
//! `src/engine/crown.ts`; keep the two in step.
//!
//! Alberta's Modernized Royalty Framework: 5% until gross revenue since first production reaches C*, then
//! price-sensitive rates (oil by C$/m³, gas by C$/GJ, NGL on the butane schedule) with the maturity
//! adjustment, never below 5%. British Columbia's 2027 framework uses Alberta's curves until B.C. publishes
//! its own. Saskatchewan is a placeholder model whose parameters come in through `SkParams`.

pub const M3_PER_BBL: f64 = 0.158987294928;
pub const E3M3_PER_MCF: f64 = 0.028316846592;
pub const GJ_PER_MMBTU: f64 = 1.055056;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CrownProvince {
    Ab,
    Bc,
    Sk,
}

impl CrownProvince {
    pub fn code(self) -> &'static str {
        match self {
            CrownProvince::Ab => "AB",
            CrownProvince::Bc => "BC",
            CrownProvince::Sk => "SK",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SkParams {
    pub incentive_rate: f64,
    pub incentive_m3: f64,
    pub min_rate: f64,
    pub max_rate: f64,
    pub low_price_cad_m3: f64,
    pub high_price_cad_m3: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CrownSpec {
    pub province: CrownProvince,
    /// Share of the working interest's production on Crown land, 0-1.
    pub share: f64,
    /// Alberta and B.C.: the cost allowance C*, C$.
    pub allowance_cad: f64,
    /// Gross revenue before the as-of date, C$; `None` estimates it from history at first-month prices.
    pub prior_revenue_cad: Option<f64>,
    pub cad_per_usd: f64,
    pub sk: SkParams,
}

/// C*, the drilling and completion cost allowance, C$.
pub fn c_star(tvd_m: f64, tll_m: f64, proppant_t: f64) -> f64 {
    let deep = if tvd_m > 2000.0 {
        3120.0 * (tvd_m - 2000.0)
    } else {
        0.0
    };
    (1170.0 * (tvd_m - 249.0) + deep + 800.0 * tll_m + 0.6 * tvd_m * proppant_t).max(0.0)
}

pub fn ab_oil_rate(pp: f64) -> f64 {
    let r = if pp <= 251.7 {
        0.1
    } else if pp <= 409.02 {
        (pp - 251.7) * 0.00071 + 0.1
    } else if pp <= 723.64 {
        (pp - 409.02) * 0.00039 + 0.2117
    } else {
        (pp - 723.64) * 0.0002 + 0.3344
    };
    r.min(0.4)
}

pub fn ab_gas_rate(pp: f64) -> f64 {
    let r = if pp <= 2.4 {
        0.05
    } else if pp <= 3.0 {
        (pp - 2.4) * 0.06 + 0.05
    } else if pp <= 6.75 {
        (pp - 3.0) * 0.0425 + 0.086
    } else {
        (pp - 6.75) * 0.0225 + 0.24538
    };
    r.min(0.36)
}

pub fn ab_ngl_rate(pp: f64) -> f64 {
    let r = if pp <= 176.19 {
        0.1
    } else if pp <= 286.31 {
        (pp - 176.19) * 0.00101 + 0.1
    } else if pp <= 506.55 {
        (pp - 286.31) * 0.00055 + 0.21155
    } else {
        (pp - 506.55) * 0.00031 + 0.33356
    };
    r.min(0.36)
}

/// The maturity adjustment for a low-rate well (negative), from monthly 8/8 production.
pub fn ab_maturity(oil_well: bool, q: f64) -> f64 {
    if oil_well {
        if q < 194.0 {
            (q - 194.0) * 0.00135
        } else {
            0.0
        }
    } else if q < 345.5 {
        (q - 345.5) * 0.0004937
    } else {
        0.0
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CrownRates {
    pub oil: f64,
    pub gas: f64,
    pub ngl: f64,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct CrownState {
    pub cum_rev_cad: f64,
    pub cum_oil_m3: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct CrownMonth {
    pub oil: f64,
    pub gas: f64,
    pub ngl: f64,
    pub oil_price: f64,
    pub gas_price: f64,
    pub ngl_price: f64,
    pub btu: f64,
    pub boe_gas: f64,
}

fn price_cad_m3(usd_per_bbl: f64, cad: f64) -> f64 {
    usd_per_bbl * cad / M3_PER_BBL
}
fn price_cad_gj(usd_per_mcf: f64, cad: f64, btu: f64) -> f64 {
    usd_per_mcf * cad / (btu * GJ_PER_MMBTU)
}

/// This month's rates on 8/8 production, given the running totals before the month.
pub fn crown_rates(spec: &CrownSpec, st: &CrownState, m: &CrownMonth) -> CrownRates {
    let rev8 = m.oil * m.oil_price + m.gas * m.gas_price + m.ngl * m.ngl_price;
    if rev8.is_nan() || rev8 <= 0.0 {
        return CrownRates::default();
    }
    let cad = spec.cad_per_usd;
    if spec.province == CrownProvince::Sk {
        let s = &spec.sk;
        if st.cum_oil_m3 < s.incentive_m3 {
            let r = s.incentive_rate;
            return CrownRates {
                oil: r,
                gas: r,
                ngl: r,
            };
        }
        let f = ((price_cad_m3(m.oil_price, cad) - s.low_price_cad_m3)
            / (s.high_price_cad_m3 - s.low_price_cad_m3).max(1.0))
        .clamp(0.0, 1.0);
        let oil = s.min_rate + f * (s.max_rate - s.min_rate);
        return CrownRates {
            oil,
            gas: s.min_rate.max(oil * 0.6),
            ngl: oil,
        };
    }
    if st.cum_rev_cad < spec.allowance_cad {
        return CrownRates {
            oil: 0.05,
            gas: 0.05,
            ngl: 0.05,
        };
    }
    let boe = m.oil + m.ngl + m.gas / m.boe_gas;
    let oil_well = m.oil + m.ngl >= m.gas / m.boe_gas;
    let adj = if oil_well {
        ab_maturity(true, boe * M3_PER_BBL)
    } else {
        ab_maturity(false, (m.gas + (m.oil + m.ngl) * m.boe_gas) * E3M3_PER_MCF)
    };
    CrownRates {
        oil: (ab_oil_rate(price_cad_m3(m.oil_price, cad)) + adj).max(0.05),
        gas: (ab_gas_rate(price_cad_gj(m.gas_price, cad, m.btu)) + adj).max(0.05),
        ngl: (ab_ngl_rate(price_cad_m3(m.ngl_price, cad)) + adj).max(0.05),
    }
}

/// Moves the running totals past a month.
pub fn crown_advance(spec: &CrownSpec, st: &mut CrownState, m: &CrownMonth) {
    st.cum_rev_cad +=
        (m.oil * m.oil_price + m.gas * m.gas_price + m.ngl * m.ngl_price) * spec.cad_per_usd;
    st.cum_oil_m3 += m.oil * M3_PER_BBL;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alberta_rates_follow_the_schedule() {
        assert_eq!(ab_oil_rate(200.0), 0.1);
        assert!((ab_oil_rate(409.02) - 0.2117).abs() < 1e-3);
        assert_eq!(ab_oil_rate(5000.0), 0.4);
        assert_eq!(ab_gas_rate(2.0), 0.05);
        assert!((ab_gas_rate(3.0) - 0.086).abs() < 1e-9);
        assert_eq!(ab_gas_rate(100.0), 0.36);
        assert!(ab_maturity(true, 100.0) < 0.0);
        assert_eq!(ab_maturity(true, 500.0), 0.0);
        let a = c_star(2500.0, 2000.0, 3000.0);
        let want = 1170.0 * 2251.0 + 3120.0 * 500.0 + 800.0 * 2000.0 + 0.6 * 2500.0 * 3000.0;
        assert!((a - want).abs() < 1e-6);
    }
}
