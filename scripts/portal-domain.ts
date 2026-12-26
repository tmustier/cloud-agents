import { getDomain } from "tldts";

const site = (name: string) => getDomain(name, { allowPrivateDomains: true });

/**
 * Why portals can't be at `portals` while the page is at `page`. Names under one registered domain set cookies for
 * each other, so agents' apps must not share one with the page.
 */
export function portalDomainProblem(portals: string, page: string | undefined): string | undefined {
  if (page === undefined) {
    return "PORTAL_DOMAIN needs CLOUD_AGENTS_DOMAIN, whose sign-in portals use.";
  }
  if (site(portals) === null) {
    return `PORTAL_DOMAIN ${portals} is not a name under a registered domain.`;
  }
  return site(portals) === site(page)
    ? `PORTAL_DOMAIN ${portals} and CLOUD_AGENTS_DOMAIN ${page} are both under ${site(page)}. Portals need a domain of their own.`
    : undefined;
}
