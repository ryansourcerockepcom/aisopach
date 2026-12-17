/// Identity resolved by the token/directory boundary, never accepted as browser authority.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedIdentity {
    pub issuer: String,
    pub subject: String,
    pub username: String,
}
