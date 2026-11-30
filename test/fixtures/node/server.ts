import express from "express";
import { Hono } from "hono";
import * as GenericTranslation from "@generic-translation/node";
import { getGenericTranslation, getDictionary, genericTranslationExpress, genericTranslationHono, tx, withRequestLocale, type GenericTranslationHonoVariables } from "@generic-translation/node";
import { WELCOME, SUBJECT, CTA } from "./messages";

const app = express();
app.use(genericTranslationExpress());

app.get("/", (req, res) => {
  res.send(req.t("Hello {name}, you have {count, plural, one {# message} other {# messages}}.", { name: "Ada", count: 3 }));
});

app.get("/cart", (req, res) => {
  const { t } = req;
  res.json({ empty: t("Your cart is empty."), welcome: t(WELCOME, { name: "Ada" }) });
});

export async function invoiceEmail(month: string) {
  const t = await getGenericTranslation();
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
  const t = await GenericTranslation.getGenericTranslation("es");
  return t("Fresh bread daily");
}

export const handler = (req: unknown) =>
  withRequestLocale(req, (t, locale) => `${t("Served in {locale}", { locale })}`);

const hono = new Hono<{ Variables: GenericTranslationHonoVariables }>();
hono.use(genericTranslationHono());
hono.get("/", (c) => c.text(c.get("t")("Hello from Hono!")));
