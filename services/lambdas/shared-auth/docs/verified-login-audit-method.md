# Login method comes from verified authentication

The physical CMP passkey test exposed a real method-classification defect: native
passkey sign-in succeeded, while LOGIN said EMAIL_OTP. The old PostAuthentication
writer read clientMetadata.authMethod, a field never set by the supported passkey
path and directly controllable by a caller of Cognito's public challenge API.
Adding that flag to the browser/API path would not establish trustworthy provenance.

The writer now records successful custom authentication in Define Auth Challenge.
It accepts only a successful CUSTOM_CHALLENGE with the server-created metadata
PASSKEY or EMAIL_OTP, mapping to the existing persisted PASSKEY_DIY / EMAIL_OTP
values. Failed, unknown or different challenge types cannot issue tokens or create
a successful LOGIN through that branch. ClientMetadata does not classify the method.
PostAuthentication remains a no-op so it cannot duplicate or reclassify the event.
No browser contract, identity layout, signing key or audit history is changed.

This is an explicit Cognito-platform adaptation of the old writer location:
[Define Auth Challenge](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-define-auth-challenge.html)
provides the verified challenge sequence, including its name, result and metadata;
[Create Auth Challenge](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-create-auth-challenge.html)
is where this module creates the metadata. The emitted triggerSource truthfully
names DefineAuthChallenge_Authentication. Existing failure signals/EMF remain.

The regression failed before the correction. Tests cover actual passkey/OTP method
selection with opposite forged browser metadata, no duplicate PostAuthentication
LOGIN, and refusal of failed/unrecognized challenges. Full release verification
also requires login_methods.py to read real LOGIN events correlated with the public
OTP, software-passkey and second-brand login phases on the final-build stack.
The frozen CMP candidate remains unchanged until supported release adoption.
