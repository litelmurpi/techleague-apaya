/** `GET /api/report-recipients`. `enabled` is false while the deployment has no email provider. */
export type ReportRecipient = {
  id: string;
  email: string;
  verified: boolean;
  lastDelivery: { status: "SENDING" | "SENT" | "FAILED"; at: string } | null;
};
export type ReportRecipients = { items: ReportRecipient[]; enabled: boolean };

export const MAX_RECIPIENTS = 3;
