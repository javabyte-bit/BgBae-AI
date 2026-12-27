import { Resend } from "resend";

import { env } from "../config/env.js";
import { ServiceUnavailableError } from "../utils/errors.js";

type OutgoingEmail = {
  to: string;
  subject: string;
  html: string;
  text: string;
};

/**
 * Sends a transactional email through Resend.
 *
 * When RESEND_API_KEY is not configured the message is logged instead of sent,
 * so verification and reset flows stay testable without an email provider.
 */
async function sendEmail(message: OutgoingEmail): Promise<boolean> {
  if (!env.resendApiKey) {
    console.warn(
      "[bgbae-api] RESEND_API_KEY is not set, so this email was not sent.\n" +
        `  To: ${message.to}\n  Subject: ${message.subject}\n${message.text}`,
    );
    return false;
  }

  const resend = new Resend(env.resendApiKey);
  const { error } = await resend.emails.send({
    from: env.emailFrom,
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.text,
  });

  if (error) {
    throw new ServiceUnavailableError(
      `Email delivery failed: ${error.message}`,
      "EMAIL_SEND_FAILED",
    );
  }

  return true;
}

function layout(heading: string, body: string, actionLabel: string, actionUrl: string): string {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f6f6f7;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#1c1c1e;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px;">
      <h1 style="margin:0 0 16px;font-size:20px;">${heading}</h1>
      <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#4a4a4f;">${body}</p>
      <a href="${actionUrl}" style="display:inline-block;background:#ff6b5b;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:12px;font-size:14px;font-weight:600;">${actionLabel}</a>
      <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#8a8a8e;">If the button does not work, copy this link into your browser:<br />${actionUrl}</p>
    </div>
  </body>
</html>`;
}

export async function sendVerificationEmail(input: {
  to: string;
  name: string;
  token: string;
}): Promise<boolean> {
  const actionUrl = `${env.apiPublicUrl}/api/auth/verify-email?token=${encodeURIComponent(input.token)}`;
  const greeting = input.name ? `Hi ${input.name},` : "Hi,";

  return sendEmail({
    to: input.to,
    subject: "Confirm your BgBae AI email address",
    text: `${greeting}\n\nConfirm your email address to activate your BgBae AI account:\n${actionUrl}\n\nIf you did not create this account you can ignore this email.`,
    html: layout(
      "Confirm your email address",
      `${greeting}<br /><br />Confirm your email address to activate your BgBae AI account. This link expires in 24 hours.`,
      "Confirm email",
      actionUrl,
    ),
  });
}

export async function sendPasswordResetEmail(input: {
  to: string;
  name: string;
  token: string;
}): Promise<void> {
  const actionUrl = `${env.appUrl}/?resetToken=${encodeURIComponent(input.token)}`;
  const greeting = input.name ? `Hi ${input.name},` : "Hi,";

  await sendEmail({
    to: input.to,
    subject: "Reset your BgBae AI password",
    text: `${greeting}\n\nReset your BgBae AI password using this link:\n${actionUrl}\n\nThis link expires in 1 hour and can be used once. If you did not request it, you can ignore this email.`,
    html: layout(
      "Reset your password",
      `${greeting}<br /><br />Use the button below to choose a new password. This link expires in 1 hour and can be used once.`,
      "Reset password",
      actionUrl,
    ),
  });
}
