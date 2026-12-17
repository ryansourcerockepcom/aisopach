// His "client-<role>" policy for the Admin client role: reading the company's members only. ManageClientUsers is
// nobody's yet: a company's seats are added by us until the seat model is settled.
permit (
    principal is Authentication::User,
    action in [Authentication::Action::"ReadClientUsers"],
    resource is Authentication::Resource
) when {
    principal.enabled && principal.appId == "aisopach" &&
    resource.appId == "aisopach" && resource.clientId != "" && principal.clientId == resource.clientId && principal.roles.contains("Admin")
};
