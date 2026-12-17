/** Which company to work in after sign-in: one set up for the person first, else the self sign-up company. */
export function pickDestination(
  clients: { clientId: string }[],
  signupCompany: string,
): string | undefined {
  return (clients.find((c) => c.clientId !== signupCompany) ?? clients[0])
    ?.clientId;
}
