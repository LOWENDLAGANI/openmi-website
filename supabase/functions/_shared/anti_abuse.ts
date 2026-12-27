// Shared anti-abuse utilities for Openmi Website Supabase Edge Functions:
// - Canonical email normalization (matches SQL `public.canonicalize_email`)
// - Disposable / temporary email domain detection
// - IPv4 /24 and IPv6 /48 subnet extraction
// - SHA-256 hex hashing
// - OAuth identity extraction
// - Cloudflare Turnstile server-side verification

import type { User } from "https://esm.sh/@supabase/supabase-js@2";

export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  // Major temp-mail & burner services
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "10minutemail.co.uk",
  "10minemail.com",
  "10mail.org",
  "20minutemail.com",
  "20minutemail.it",
  "33mail.com",
  "anonbox.net",
  "anonymbox.com",
  "antispam.de",
  "binkmail.com",
  "bobmail.info",
  "burnermail.io",
  "byom.de",
  "crazymailing.com",
  "deadaddress.com",
  "discard.email",
  "discardmail.com",
  "discardmail.de",
  "disposableaddress.com",
  "disposableemailaddresses.com",
  "disposableinbox.com",
  "disposeamail.com",
  "dispostable.com",
  "dm.w3internet.co.uk",
  "dodgeit.com",
  "dodgit.com",
  "dontreg.com",
  "dropmail.me",
  "e4ward.com",
  "emailfake.com",
  "emailondeck.com",
  "emailsensei.com",
  "emailtemporanea.com",
  "emailtemporanea.net",
  "emailtemporar.ro",
  "emailtemporario.com.br",
  "emailthe.net",
  "emailtmp.com",
  "emailwarden.com",
  "emkei.cz",
  "fakeinbox.com",
  "fakemail.fr",
  "fakemailgenerator.com",
  "fastacura.com",
  "filzmail.com",
  "fivemail.de",
  "fudgerub.com",
  "getairmail.com",
  "getnada.com",
  "getonemail.com",
  "gishpuppy.com",
  "gmial.com",
  "grr.la",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "harakirimail.com",
  "hatespam.org",
  "hidemail.de",
  "hmamail.com",
  "hopemail.biz",
  "hulapla.de",
  "ieatspam.eu",
  "ieatspam.info",
  "ihateyoualot.info",
  "imails.info",
  "inboxalias.com",
  "inboxclean.com",
  "inboxclean.org",
  "inboxkitten.com",
  "incognitomail.com",
  "incognitomail.net",
  "incognitomail.org",
  "instant-mail.de",
  "instantemailaddress.com",
  "ipoo.org",
  "irish2me.com",
  "jetable.com",
  "jetable.fr.nf",
  "jetable.net",
  "jetable.org",
  "kasmail.com",
  "killmail.com",
  "killmail.net",
  "klzlk.com",
  "koszmail.pl",
  "kurzepost.de",
  "letthemeatspam.com",
  "lhsdv.com",
  "lifebyfood.com",
  "link2mail.net",
  "litedrop.com",
  "lol.ovpn.to",
  "lookugly.com",
  "lopl.co.cc",
  "lortemail.dk",
  "lr78.com",
  "maboard.com",
  "mail-temporaire.fr",
  "mail.by",
  "mail.mezimages.net",
  "mail2rss.org",
  "mail333.com",
  "mail4trash.com",
  "mailbidon.com",
  "mailblocks.com",
  "mailcatch.com",
  "maildrop.cc",
  "maileater.com",
  "mailexpire.com",
  "mailfa.tk",
  "mailforspam.com",
  "mailfreeonline.com",
  "mailguard.me",
  "mailin8r.com",
  "mailinater.com",
  "mailinator.com",
  "mailinator.net",
  "mailinator.org",
  "mailinator2.com",
  "mailincubator.com",
  "mailismagic.com",
  "mailme.ir",
  "mailme.lv",
  "mailmetrash.com",
  "mailmoat.com",
  "mailnator.com",
  "mailnesia.com",
  "mailnull.com",
  "mailorg.org",
  "mailpick.biz",
  "mailrock.biz",
  "mailscrap.com",
  "mailshell.com",
  "mailsiphon.com",
  "mailslite.com",
  "mailtemp.info",
  "mailtome.de",
  "mailtothis.com",
  "mailtrash.net",
  "mailtv.net",
  "mailtv.tv",
  "mailzilla.com",
  "mailzilla.org",
  "mbx.cc",
  "mega.zik.dj",
  "meinspamschutz.de",
  "meltmail.com",
  "messagebeamer.de",
  "mintemail.com",
  "moakt.cc",
  "moakt.co",
  "moakt.com",
  "moakt.ws",
  "mohmal.com",
  "mohmal.im",
  "mohmal.in",
  "mohmal.tech",
  "moncourrier.fr.nf",
  "monemail.fr.nf",
  "monmail.fr.nf",
  "mt2009.com",
  "mt2014.com",
  "mt2015.com",
  "mycleaninbox.net",
  "mymail-in.net",
  "mypacks.net",
  "mypartyclip.de",
  "myphantomemail.com",
  "myspamless.com",
  "mytemp.email",
  "mytempemail.com",
  "mytrashmail.com",
  "nada.email",
  "nada.ltd",
  "neomailbox.com",
  "nepwk.com",
  "nervmich.net",
  "nervtmich.net",
  "netmails.com",
  "netmails.net",
  "netzidiot.de",
  "neverbox.com",
  "no-spam.ws",
  "nobulk.com",
  "noclickemail.com",
  "nogmailspam.info",
  "nomail.xl.cx",
  "nomail2me.com",
  "nomorespamemails.com",
  "nospam.ze.tc",
  "nospam4.us",
  "nospamfor.us",
  "nospamthanks.info",
  "notmailinator.com",
  "nowmymail.com",
  "nurfuerspam.de",
  "objectmail.com",
  "obobbo.com",
  "odnorazovoe.ru",
  "oneoffemail.com",
  "onewaymail.com",
  "oopi.org",
  "ordinaryamerican.net",
  "otherinbox.com",
  "ourklips.com",
  "outlawspam.com",
  "ovpn.to",
  "owlpic.com",
  "pancakemail.com",
  "pimpedupmyspace.com",
  "pjjkp.com",
  "plexolan.de",
  "politikerclub.de",
  "poofy.org",
  "pookmail.com",
  "privacy.net",
  "proxymail.eu",
  "prtnx.com",
  "putthisinyourspamdatabase.com",
  "quickinbox.com",
  "rcpt.at",
  "reallymymail.com",
  "realtyalerts.ca",
  "recode.me",
  "recursor.net",
  "recyclemail.dk",
  "regbypass.com",
  "rejectmail.com",
  "rhyta.com",
  "rklips.com",
  "rmqkr.net",
  "rppkn.com",
  "rtrtr.com",
  "s0ny.net",
  "safe-mail.net",
  "safersignup.de",
  "safetymail.info",
  "safetypost.de",
  "sandelf.de",
  "saynotospams.com",
  "selfdestructingmail.com",
  "sendspamhere.com",
  "sharklasers.com",
  "shieldemail.com",
  "shiftmail.com",
  "shitmail.me",
  "shortmail.net",
  "sibmail.com",
  "skeefmail.com",
  "slaskpost.se",
  "slopsbox.com",
  "smellfear.com",
  "snakemail.com",
  "sneakemail.com",
  "snkmail.com",
  "sofimail.com",
  "sofort-mail.de",
  "sogetthis.com",
  "soodonims.com",
  "spam.la",
  "spam.su",
  "spam4.me",
  "spamavert.com",
  "spambob.com",
  "spambob.net",
  "spambob.org",
  "spambog.com",
  "spambog.de",
  "spambog.ru",
  "spambox.info",
  "spambox.irishspringrealty.com",
  "spambox.us",
  "spamcannon.com",
  "spamcannon.net",
  "spamcero.com",
  "spamcon.org",
  "spamcorptastic.com",
  "spamcowboy.com",
  "spamcowboy.net",
  "spamcowboy.org",
  "spamday.com",
  "spamex.com",
  "spamfree24.com",
  "spamfree24.de",
  "spamfree24.eu",
  "spamfree24.info",
  "spamfree24.net",
  "spamfree24.org",
  "spamgourmet.com",
  "spamgourmet.net",
  "spamgourmet.org",
  "spamherelots.com",
  "spamhereplease.com",
  "spamhole.com",
  "spamify.com",
  "spaminator.de",
  "spamkill.info",
  "spaml.com",
  "spaml.de",
  "spammotel.com",
  "spamobox.com",
  "spamoff.de",
  "spamslicer.com",
  "spamspot.com",
  "spamthis.co.uk",
  "spamthisplease.com",
  "spamtrail.com",
  "speed.1s.fr",
  "supergreatmail.com",
  "supermailer.jp",
  "suremail.info",
  "teewars.org",
  "teleworm.com",
  "teleworm.us",
  "temp-mail.de",
  "temp-mail.io",
  "temp-mail.org",
  "temp-mail.ru",
  "tempalias.com",
  "tempe-mail.com",
  "tempemail.biz",
  "tempemail.co.za",
  "tempemail.com",
  "tempemail.net",
  "tempinbox.co.uk",
  "tempinbox.com",
  "tempmail.co",
  "tempmail.de",
  "tempmail.eu",
  "tempmail.it",
  "tempmail.net",
  "tempmail.plus",
  "tempmail.us",
  "tempmail2.com",
  "tempmaildemo.com",
  "tempmailer.com",
  "tempmailer.de",
  "tempomail.fr",
  "temporarily.de",
  "temporarioemail.com.br",
  "temporaryemail.net",
  "temporaryemail.us",
  "temporaryforwarding.com",
  "temporaryinbox.com",
  "temporarymailaddress.com",
  "tempthe.net",
  "thanksnospam.info",
  "thankyou2010.com",
  "thisisnotmyrealemail.com",
  "throwawayemailaddress.com",
  "throwawaymail.com",
  "tilien.com",
  "tmail.ws",
  "tmailinator.com",
  "tradermail.info",
  "trash-amil.com",
  "trash-mail.at",
  "trash-mail.com",
  "trash-mail.de",
  "trash2009.com",
  "trashemail.de",
  "trashmail.at",
  "trashmail.com",
  "trashmail.de",
  "trashmail.me",
  "trashmail.net",
  "trashmail.org",
  "trashmail.ws",
  "trashmailer.com",
  "trashymail.com",
  "trashymail.net",
  "trbvm.com",
  "turual.com",
  "twinmail.de",
  "tyldd.com",
  "uggsrock.com",
  "upliftnow.com",
  "uplipht.com",
  "venompen.com",
  "veryrealemail.com",
  "viditag.com",
  "viewcastmedia.com",
  "viewcastmedia.net",
  "viewcastmedia.org",
  "wegwerfadresse.de",
  "wegwerfemail.de",
  "wegwerfmail.de",
  "wegwerfmail.net",
  "wegwerfmail.org",
  "wetrainbayarea.com",
  "wetrainbayarea.org",
  "wh4f.org",
  "whyspam.me",
  "willselfdestruct.com",
  "winemaven.info",
  "wronghead.com",
  "wuzup.net",
  "wuzupmail.net",
  "www.e4ward.com",
  "www.gishpuppy.com",
  "www.mailinator.com",
  "wwwnew.eu",
  "xagloo.com",
  "xemaps.com",
  "xents.com",
  "xmaily.com",
  "xoxy.net",
  "yep.it",
  "yogamaven.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "yuurok.com",
  "zehnminutenmail.de",
  "zippymail.info",
  "zoaxe.com",
  "zoemail.org",
]);

export function canonicalizeEmail(email: string): string {
  const clean = String(email ?? "").trim().toLowerCase();
  const at = clean.indexOf("@");
  if (at <= 0) return clean;

  let local = clean.slice(0, at);
  let domain = clean.slice(at + 1);

  if (domain === "googlemail.com") {
    domain = "gmail.com";
  }

  const plus = local.indexOf("+");
  if (plus > 0) {
    local = local.slice(0, plus);
  }

  if (domain === "gmail.com") {
    local = local.replace(/\./g, "");
  }

  return `${local}@${domain}`;
}

export function isDisposableEmail(email: string): boolean {
  const clean = String(email ?? "").trim().toLowerCase();
  const at = clean.indexOf("@");
  if (at <= 0) return false;
  const domain = clean.slice(at + 1);
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;

  // Also check parent domain for multi-level disposable subdomains (e.g. sub.yopmail.com)
  const parts = domain.split(".");
  if (parts.length > 2) {
    const parent = parts.slice(-2).join(".");
    if (DISPOSABLE_EMAIL_DOMAINS.has(parent)) return true;
  }
  return false;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function extractPrimaryOAuthIdentity(user: User): string | null {
  const identities = Array.isArray(user.identities) ? user.identities : [];
  for (const identity of identities) {
    const provider = String(identity.provider ?? "").trim().toLowerCase();
    const providerId = String(identity.id ?? "").trim();
    if (provider && provider !== "email" && providerId) {
      return `${provider}:${providerId}`;
    }
  }
  return null;
}

export function extractClientIp(req: Request): string | null {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return null;
}

export function extractIpSubnet(ip: string | null): string | null {
  if (!ip) return null;
  const clean = ip.trim();
  if (!clean) return null;

  // IPv4 -> /24
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(clean);
  if (ipv4Match) {
    return `${ipv4Match[1]}.${ipv4Match[2]}.${ipv4Match[3]}.0/24`;
  }

  // IPv6 -> /48 (first 3 hextets normalized)
  if (clean.includes(":")) {
    const expanded = expandIpv6(clean);
    if (expanded) {
      return `${expanded.slice(0, 3).join(":")}::/48`;
    }
  }

  return null;
}

function expandIpv6(ip: string): string[] | null {
  const halves = ip.toLowerCase().split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;
  const full = [...left, ...Array(missing).fill("0"), ...right];
  if (full.length !== 8) return null;
  return full.map((h) => h.padStart(4, "0"));
}

export async function verifyTurnstileToken(
  token: string,
  clientIp: string | null,
): Promise<{ ok: boolean; error?: string; degraded?: boolean }> {
  const secret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
  if (!secret) {
    console.warn("[anti_abuse] TURNSTILE_SECRET_KEY is not configured; failing open.");
    return { ok: true, degraded: true };
  }
  const cleanToken = token.trim();
  if (!cleanToken) {
    return { ok: false, error: "captcha_required" };
  }

  try {
    const form = new URLSearchParams();
    form.set("secret", secret);
    form.set("response", cleanToken);
    if (clientIp) form.set("remoteip", clientIp);

    const resp = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) {
      console.warn("[anti_abuse] Turnstile siteverify returned HTTP", resp.status, "— failing open.");
      return { ok: true, degraded: true };
    }
    const json = (await resp.json()) as { success?: boolean; "error-codes"?: string[] };
    if (json.success === true) {
      return { ok: true };
    }
    return {
      ok: false,
      error: Array.isArray(json["error-codes"]) && json["error-codes"].length > 0
        ? json["error-codes"][0]
        : "captcha_failed",
    };
  } catch (err) {
    console.warn("[anti_abuse] Turnstile verification unavailable — failing open:", err);
    return { ok: true, degraded: true };
  }
}
