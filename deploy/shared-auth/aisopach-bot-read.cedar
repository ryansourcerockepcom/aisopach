// Ours: a bot someone connected (services/lambdas/mcp) may see that person's own projects, when they gave it that
// permission on the consent screen and hold a licence. Tested in services/lambdas/mcp/tests/cedar.rs.
permit (
    principal is Authentication::User,
    action == Authentication::Action::"ReadProjects",
    resource is Authentication::Resource
) when {
    principal.enabled && principal.appId == "aisopach" &&
    resource.appId == "aisopach" && principal.userId == resource.subjectId &&
    principal.clientId == resource.clientId &&
    context.licensed && context.scopes.contains("aisopach.read")
};
