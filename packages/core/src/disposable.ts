/**
 * Throwaway-inbox domains refused at trial signup (existing users can still sign in).
 * shortcut: the most used ~120 services, not every one; swap for a maintained list (disposable-email-domains) when a package can be added.
 */
const DISPOSABLE = new Set(`
0-mail.com 10minutemail.com 10minutemail.net 20minutemail.com 33mail.com anonbox.net anonymbox.com binkmail.com bobmail.info
burnermail.io byom.de chacuo.net clrmail.com cock.li cuvox.de dayrep.com deadaddress.com discard.email discardmail.com
disposableemailaddresses.com dispostable.com dodgit.com dropmail.me dumpmail.de e4ward.com einrot.com emailondeck.com
emailtemporanea.net fakeinbox.com fakemail.net fastacura.com filzmail.com fleckens.hu getairmail.com getnada.com gishpuppy.com
grr.la guerrillamail.biz guerrillamail.com guerrillamail.de guerrillamail.info guerrillamail.net guerrillamail.org
guerrillamailblock.com gustr.com harakirimail.com hidemail.de incognitomail.org inboxbear.com inboxkitten.com jetable.org
jourrapide.com kasmail.com kurzepost.de letthemeatspam.com linshiyouxiang.net mail-temp.com mail.tm mail7.io mailcatch.com
maildrop.cc mailexpire.com mailforspam.com mailinator.com mailinator.net mailinator2.com mailmoat.com mailnesia.com
mailnull.com mailpoof.com mailsac.com mailtemp.info mailtothis.com meltmail.com mintemail.com moakt.com mohmal.com mt2015.com
mvrht.net mytemp.email mytrashmail.com nada.email nwldx.com objectmail.com one-time.email onewaymail.com owlymail.com
pokemail.net proxymail.eu rcpt.at rhyta.com sharklasers.com shitmail.me slopsbox.com sneakemail.com spam4.me spamavert.com
spambog.com spambox.us spamex.com spamfree24.org spamgourmet.com spamherelots.com spamhole.com spaml.com spammotel.com
superrito.com teleworm.us temp-mail.io temp-mail.org temp-mail.ru tempail.com tempinbox.com tempmail.dev tempmail.net
tempmail.plus tempmailo.com tempomail.fr temporaryemail.net temporaryinbox.com thankyou2010.com throwam.com throwawaymail.com
tmail.ws tmailor.com tmpmail.net tmpmail.org trash-mail.com trashmail.com trashmail.de trashmail.me trashmail.net
trbvm.com wegwerfemail.de wegwerfmail.de yopmail.com yopmail.fr yopmail.net zetmail.com emailfake.com fakemailgenerator.com
`.trim().split(/\s+/));

/** True for a throwaway inbox, including subdomains (x.mailinator.com). */
export function isDisposable(email: string) {
  const d = email.split('@')[1]?.toLowerCase().trim() ?? '';
  return [...DISPOSABLE].some((x) => d === x || d.endsWith(`.${x}`));
}
