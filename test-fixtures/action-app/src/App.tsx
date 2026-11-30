import { T, Var, Num, Plural, useGenericTranslation } from "@generic-translation/react";

// Fixture for .github/workflows/action-e2e.yml: the GitHub Action translates these strings.
export function App({ name, count }: { name: string; count: number }) {
  const t = useGenericTranslation();
  return (
    <main>
      <T>
        Welcome back, <b><Var name="name">{name}</Var></b>! Your dashboard is ready.
      </T>
      <T>
        <Plural
          n={count}
          name="count"
          one="You have one unread message."
          other={<>You have <Num name="unread">{count}</Num> unread messages.</>}
        />
      </T>
      <button>{t("Save changes")}</button>
      <p>{t("Hello {name}, your order has shipped.", { name })}</p>
    </main>
  );
}
