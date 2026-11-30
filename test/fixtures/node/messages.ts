import { msg } from "@loqua/node";

export const WELCOME = msg("Welcome back, {name}!");
export const SUBJECT = msg("Your invoice for {month}", { context: "email subject", id: "invoice.subject" });
export const CTA = msg("Pay now", { context: "email button" });
