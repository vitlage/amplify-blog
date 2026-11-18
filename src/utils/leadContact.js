import prisma from "@/utils/connect";
import { fetchContactById, mergeContacts, updateContactProperties, upsertContactByEmail } from "@/utils/hubspot";

// Handle the email a visitor submitted on their /l/[token] page in HubSpot, keeping
// the submission tied to the RIGHT contact.
//
// Enrichment only ever ADDS non-empty name/company fields, so we never blank out or
// clobber values already on an existing HubSpot contact.
//
// Best-effort: the caller runs this fire-and-forget so HubSpot can never break the
// email send.
export async function ensureLeadContact(lead, email) {
  if (!lead || !email) return { skipped: true };

  const properties = {};
  if (lead.firstName) properties.firstname = lead.firstName;
  if (lead.lastName) properties.lastname = lead.lastName;
  if (lead.company) properties.company = lead.company;

  // Known contact (personalized landing page): the email always lands on THIS contact.
  //  - contact has no email yet -> write it straight into its Email field;
  //  - the email already sits on another contact (e.g. one HubSpot's Collected Forms
  //    just created), or this contact already has a different email -> merge that
  //    contact in, so this one stays the record and gains the address (as Email if
  //    it had none, else as an additional email). Never a duplicate.
  // HubSpot gives a merged contact a NEW id, so we always resolve the current id
  // first and store it back on the lead page (else the next submit can't merge).
  if (lead.hubspotId) {
    const cur = await fetchContactById(lead.hubspotId);
    let primaryId = cur?.hubspotId || String(lead.hubspotId);
    const want = String(email).trim().toLowerCase();
    if (cur && cur.email.toLowerCase() !== want) {
      let written = false;
      if (!cur.email) {
        written = await updateContactProperties(primaryId, { email })
          .then(() => true)
          .catch(() => false); // 409: that email already belongs to another contact
      }
      if (!written) {
        // No name/company here: a colleague's address must not get relabeled as this person.
        const { id, skipped } = await upsertContactByEmail(email, {});
        if (!skipped && id && String(id) !== primaryId) {
          const merged = await mergeContacts(primaryId, id);
          primaryId = String(merged?.id || primaryId);
          if (!cur.email) await updateContactProperties(primaryId, { email }).catch(() => {});
        }
      }
    }
    if (primaryId !== String(lead.hubspotId)) {
      await prisma.leadPage.update({ where: { token: lead.token }, data: { hubspotId: primaryId } });
    }
    return { id: primaryId };
  }

  // Unknown contact (e.g. the main-site "try it"): create the contact by email and
  // link it on first submit so engagement tracking starts syncing to it.
  const { id, skipped } = await upsertContactByEmail(email, properties);
  if (skipped || !id) return { skipped: true };
  await prisma.leadPage.update({
    where: { token: lead.token },
    data: { hubspotId: id },
  });
  return { id };
}
