//! The disclosures on everything AIsopach generates, repeated from `applications/app/src/disclaimers.ts`, the one
//! place the wording is kept. The test below fails when the two differ.

pub const TITLE: &str = "Important notice: information and analysis only";
pub const SHORT: &str = "For information and analysis purposes only. Not investment, financial, legal, tax or engineering advice. All results must be independently verified by qualified third parties. AIsopach accepts no responsibility for any valuation, bid or decision based on this material.";
pub const PARAS: [&str; 5] = [
    "This material was generated with AIsopach software, in part with artificial intelligence, from data and assumptions supplied by the user or by third parties. It is provided for information and analysis purposes only.",
    "It is not a reserves report, a reserves audit, an engineering or geological opinion, a fairness opinion, an appraisal, or investment, financial, legal, tax or accounting advice. It is not certified by a qualified reserves evaluator or auditor, and it is not a recommendation to buy, sell, bid on or finance any property, interest or security.",
    "Every forecast, reserves volume, category, price, cost, tax, royalty, cash flow, present value, valuation, bid range, walk-away price and other result in this material may be incomplete or wrong. Each one must be independently checked and verified by qualified third parties (such as an independent petroleum engineer, reserves evaluator, geologist, landman, accountant or attorney) before anyone relies on it, files it, or shares it with buyers, sellers, lenders, investors or regulators.",
    "AIsopach, its owners, officers, employees and affiliates accept no responsibility or liability for any valuation, for any price paid or bid, for over-bidding or under-bidding on any property, for any acquisition, divestiture, loan, investment or other decision, or for any loss or damage of any kind arising from the use of, or reliance on, this material. Anyone who uses it does so entirely at their own risk.",
    "The material is provided \"as is\", without warranty of any kind, to the fullest extent permitted by law, and is subject to the AIsopach Terms of Use.",
];

#[cfg(test)]
mod tests {
    #[test]
    fn the_wording_is_the_apps() {
        let app = include_str!("../../../../applications/app/src/disclaimers.ts");
        for text in [super::TITLE, super::SHORT].iter().chain(&super::PARAS) {
            let quoted = format!("\"{}\"", text.replace('"', "\\\""));
            assert!(app.contains(&quoted), "not in disclaimers.ts: {text}");
        }
        let paras = &app[app.find("DISCLAIMER_PARAS").unwrap()..];
        let paras = &paras[..paras.find("\n];").unwrap()];
        assert_eq!(paras.lines().count() - 1, super::PARAS.len());
    }
}
