// His permissions.py "self" policy for application aisopach: a person on their own profile, passkeys,
// e-mail, company selection and session (deploy/07-auth-stack.sh).
permit (
    principal is Authentication::User,
    action in [Authentication::Action::"ReadProfile", Authentication::Action::"UpdateProfile", Authentication::Action::"ListPasskeys", Authentication::Action::"RegisterPasskey", Authentication::Action::"RemovePasskey", Authentication::Action::"ChangeEmail", Authentication::Action::"SelectClient", Authentication::Action::"EndSession"],
    resource is Authentication::Resource
) when {
    principal.enabled && principal.appId == "aisopach" &&
    resource.appId == "aisopach" && principal.userId == resource.subjectId
};
