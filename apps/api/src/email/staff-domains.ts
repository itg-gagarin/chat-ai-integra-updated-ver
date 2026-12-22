import { domainOf } from './mail-verdict';

/** Anybody can have an address here, so it can never mean "a colleague". */
const PUBLIC_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.id', 'ymail.com', 'rocketmail.com', 'outlook.com', 'outlook.co.id', 'hotmail.com',
  'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'qq.com', '163.com', '126.com', 'foxmail.com',
]);

export const isPublicDomain = (domain: string) => PUBLIC_DOMAINS.has(domain);

export function defaultStaffDomains(accounts: ReadonlyArray<string | null>): string[] {
  return [...new Set(accounts.flatMap((account) => account ? [domainOf(account)] : []))].filter((domain) => !isPublicDomain(domain));
}
