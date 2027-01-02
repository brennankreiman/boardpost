/**
 * Email provider adapters for sendEmail (./index.js). Each maps one message to the provider's
 * REST call. Adding a provider means adding one entry here and its tests.
 *
 *   url        the send endpoint
 *   headers    auth headers for the key
 *   body       the JSON body for { from, to, subject, text, html, tag }
 *   messageId  the provider's id from a 2xx answer
 */

export const PROVIDERS = Object.freeze({
  // https://resend.com/docs/api-reference/emails/send-email
  resend: Object.freeze({
    url: "https://api.resend.com/emails",
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    body: ({ from, to, subject, text, html, tag }) => ({
      from,
      to: [to],
      subject,
      text,
      ...(html === undefined ? {} : { html }),
      tags: [{ name: "category", value: tag }],
    }),
    messageId: (payload) => payload?.id,
  }),
  // https://postmarkapp.com/developer/api/email-api
  postmark: Object.freeze({
    url: "https://api.postmarkapp.com/email",
    headers: (key) => ({ "X-Postmark-Server-Token": key }),
    body: ({ from, to, subject, text, html, tag }) => ({
      From: from,
      To: to,
      Subject: subject,
      TextBody: text,
      ...(html === undefined ? {} : { HtmlBody: html }),
      Tag: tag,
      MessageStream: "outbound",
    }),
    messageId: (payload) => payload?.MessageID,
  }),
});
