# Verification email presentation

The verification template is copied byte-for-byte from Workspace
`services/infrastructure/ses-templates/otp-code.json` at commit
`d19a2cbb51488750f871f0f7184a2f4016975fee`, SHA-256
`7b9c3ca8cbe8e65b22dd1885c80f265c89547dd5ef55f5ce3ec23e61dd3b6bfe`.
The copy is compiled into Rust from `runtime/templates/otp-code.json`; both SES
and Mailgun receive the same rendered subject, plain text and HTML. Configured
project branding supplies `vendorName`, and the validated application origin
supplies the domain-bound-code host. The source's card, typography, colors,
recipient/expiry text, code in the subject and Apple autofill line are retained.
`fixtures/workspace/verification-email.json` captures a complete synthetic render;
the Rust provider tests compare all three message parts for login and both email
change steps. Workspace was inspected read-only; no reference scripts ran.
