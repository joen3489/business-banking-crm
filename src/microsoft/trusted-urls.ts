const MICROSOFT_HOSTS = ['graph.microsoft.com'];
const MICROSOFT_SUFFIXES = ['.sharepoint.com', '.sharepoint-df.com'];
const LINK_HOSTS = ['1drv.ms', 'onedrive.live.com'];
const DEMO_HOSTS = ['monitor.demo.test', 'sharepoint.demo.test', 'onedrive.demo.test'];

let demoHostsAllowed = false;

/** Demo mode only: lets the demo provider's own addresses through the checks below. Returns the previous setting. */
export function allowDemoHosts(on: boolean): boolean {
  const before = demoHostsAllowed;
  demoHostsAllowed = on;
  return before;
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

function isMicrosoftHost(host: string): boolean {
  return MICROSOFT_HOSTS.includes(host) || MICROSOFT_SUFFIXES.some((end) => host.endsWith(end));
}

function isDemoHost(host: string): boolean {
  return demoHostsAllowed && DEMO_HOSTS.includes(host);
}

/** An https address on Microsoft Graph or SharePoint (or the demo provider's host in demo mode). */
export function isMicrosoftUrl(url: string): boolean {
  const host = hostOf(url);
  return host !== null && (isMicrosoftHost(host) || isDemoHost(host));
}

/** A link worth putting in an email: SharePoint or OneDrive, or the demo drive in demo mode. */
export function isShareableLink(url: string): boolean {
  const host = hostOf(url);
  return host !== null && (isMicrosoftHost(host) || LINK_HOSTS.includes(host) || isDemoHost(host));
}
