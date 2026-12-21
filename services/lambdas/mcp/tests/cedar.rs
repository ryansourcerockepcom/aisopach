//! The policies in the sign-in store, run by Cedar: what a connected bot may and may not do.

mod common;

use cedar_policy::{ValidationMode, Validator};
use common::{bot, cedar, policies, schema};
use mcp::{SCOPE_READ, SCOPE_RUN};

#[test]
fn every_policy_fits_the_schema() {
    // The store is STRICT: a policy that does not validate is refused at deploy time.
    let r = Validator::new(schema()).validate(&policies(), ValidationMode::Strict);
    assert!(r.validation_passed(), "{r}");
}

#[test]
fn a_bot_does_only_what_the_person_gave_it() {
    let read = bot("ann", &[SCOPE_READ]);
    let both = bot("ann", &[SCOPE_READ, SCOPE_RUN]);
    let run_only = bot("ann", &[SCOPE_RUN]);
    let none = bot("ann", &[]);
    for (who, b, can_read, can_run) in [
        ("read", &read, true, false),
        ("both", &both, true, true),
        ("run only", &run_only, false, false),
        ("none", &none, false, false),
    ] {
        assert_eq!(
            cedar("aisopach", b, "ReadProjects", true),
            can_read,
            "{who}"
        );
        assert_eq!(cedar("aisopach", b, "RunReserves", true), can_run, "{who}");
        // Never without a licence.
        assert!(!cedar("aisopach", b, "ReadProjects", false), "{who}");
        assert!(!cedar("aisopach", b, "RunReserves", false), "{who}");
        // Nor through another application.
        assert!(!cedar("other", b, "ReadProjects", true), "{who}");
    }
}
