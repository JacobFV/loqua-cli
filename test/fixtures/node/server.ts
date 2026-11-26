import express from "express";
import { Hono } from "hono";
import * as Loqua from "@loqua/node";
import { getLoqua, getDictionary, loquaExpress, loquaHono, tx, withRequestLocale, type LoquaHonoVariables } from "@loqua/node";
import { WELCOME, SUBJECT, CTA } from "./messages";

const app = express();
app.use(loquaExpress());

app.get("/", (req, res) => {
  res.send(req.t("Hello {name}, you have {count, plural, one {# message} other {# messages}}.", { name: "Ada", count: 3 }));
});

app.get("/cart", (req, res) => {
  const { t } = req;
  res.json({ empty: t("Your cart is empty."), welcome: t(WELCOME, { name: "Ada" }) });
});

export async function invoiceEmail(month: string) {
  const t = await getLoqua();
  const d = await getDictionary();
  return {
    subject: t(SUBJECT, { month }),
    button: t(CTA),
    save: t("Save", { $context: "button label", $id: "actions.save" }),
    nav: d("nav.home"),
    later: await t.resolve("A brand new string {n}", { n: 1 }),
    review: await tx("User generated text is never extracted"),
  };
}

export async function spanish() {
  const t = await Loqua.getLoqua("es");
  return t("Fresh bread daily");
}

export const handler = (req: unknown) =>
  withRequestLocale(req, (t, locale) => `${t("Served in {locale}", { locale })}`);

const hono = new Hono<{ Variables: LoquaHonoVariables }>();
hono.use(loquaHono());
hono.get("/", (c) => c.text(c.get("t")("Hello from Hono!")));
