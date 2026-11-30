import React, { Fragment } from "react";
import { T, Var, Num, Currency, DateTime, Plural, Branch } from "@generic-translation/react";

const name: string = "Ada";
const count: number = 3;
const price: number = 9.5;
const when: Date = new Date(0);
const role: string = "admin";

function Link(props: { to: string; children?: React.ReactNode }) {
  return <a href={props.to}>{props.children}</a>;
}

export const cases = {
  plain: () => <T>Hello, world!</T>,
  element: () => (
    <T>
      Hello <b>world</b>!
    </T>
  ),
  nested: () => (
    <T>
      Read the <a href="/docs">docs <i>now</i></a> or <button>skip</button>.
    </T>
  ),
  selfClosing: () => (
    <T>
      Line one
      <br />
      Line two <img src="x.png" />
    </T>
  ),
  multiline: () => (
    <T>
      This sentence spans
      several lines and
      keeps single spaces.
    </T>
  ),
  stringExpr: () => (
    <T>
      Hello{" "}
      <b>there</b>
      {"!"} {`ok`}
    </T>
  ),
  varNamed: () => (
    <T>
      Hello <Var name="name">{name}</Var>, welcome back.
    </T>
  ),
  varAuto: () => (
    <T>
      <Var>{name}</Var> sent <Num>{count}</Num> files on <DateTime>{when}</DateTime> for <Currency currency="EUR">{price}</Currency>
    </T>
  ),
  varKinds: () => (
    <T>
      <Num name="count">{count}</Num> / <Currency name="price" currency="USD">{price}</Currency> / <Currency name="p2">{price}</Currency> / <DateTime name="when">{when}</DateTime>
    </T>
  ),
  plural: () => (
    <T>
      You have{" "}
      <Plural n={count} zero="no messages" one={<><Num name="n">{count}</Num> message</>} other={<><Num name="n">{count}</Num> messages</>} />.
    </T>
  ),
  pluralChildren: () => (
    <T>
      <Plural n={count} one="One item">
        Many <b>items</b>
      </Plural>
    </T>
  ),
  pluralNamedAuto: () => (
    <T>
      <Plural n={count} name="files" one={<><Var>{name}</Var> has a file</>} other={<><Var>{name}</Var> has files</>} /> and <i>more</i>
    </T>
  ),
  branch: () => (
    <T>
      <Branch branch={role} admin="Welcome, administrator" editor={<b>Editor mode</b>}>
        Welcome, guest
      </Branch>
    </T>
  ),
  branchNamedOther: () => (
    <T>
      <Branch branch={role} name="role" admin={<>Hi <Var name="name">{name}</Var></>} other="Hi stranger" />
    </T>
  ),
  context: () => <T context="button label" id="save.button">Save</T>,
  contextExpr: () => <T context={"menu item"}>Save</T>,
  escaping: () => <T>It's {"{"}curly{"}"} time &amp; 100% &lt;fun&gt; #1</T>,
  fragments: () => (
    <T>
      <>
        Inside <b>fragment</b>
      </>
      <Fragment> and plain</Fragment>
      <React.Fragment key="k"> keyed</React.Fragment>
    </T>
  ),
  emptyElement: () => (
    <T>
      Before <span></span> after {/* a comment */}
      {null}
      {false}
    </T>
  ),
  entities: () => <T>Caf&eacute;&nbsp;au lait &mdash; 5&nbsp;&euro;</T>,
  component: () => (
    <T>
      Click <Link to="/x">here</Link>
    </T>
  ),
  inPluralHash: () => (
    <T>
      <Plural n={count} one="Issue #1 only" other="Issues # many" />
    </T>
  ),
};
