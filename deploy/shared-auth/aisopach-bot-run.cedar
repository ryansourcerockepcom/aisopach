// Ours: the same bot may run reserves, economics and reports on those projects, when it was given that permission too.
// Nothing it runs is saved. To stop one bot everywhere, add a forbid policy on context.bot.
permit (
    principal is Authentication::User,
    action == Authentication::Action::"RunReserves",
    resource is Authentication::Resource
) when {
    principal.enabled && principal.appId == "aisopach" &&
    resource.appId == "aisopach" && principal.userId == resource.subjectId &&
    principal.clientId == resource.clientId &&
    context.licensed && context.scopes.contains("aisopach.read") && context.scopes.contains("aisopach.run")
};
