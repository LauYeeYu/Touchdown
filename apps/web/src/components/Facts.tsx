// One fact in a fact list (<dl className="facts">): a label, the value, and an optional detail line.

import type { ReactNode } from "react";
import { locale, t } from "@touchdown/i18n";

export function Fact({ label, value, detail }: { label: ReactNode; value: ReactNode; detail?: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <span className="facts__value">{value}</span>
        {detail && <span className="facts__detail">{detail}</span>}
      </dd>
    </div>
  );
}

/** Model names such as 737-800 stay on one line instead of breaking at the hyphen. */
export function Keep({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\S*-\S*)/).map((part, i) =>
        /-/.test(part) ? (
          <span key={i} className="keep">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/**
 * A list in the language's words ("E-pier, F-pier and G-pier", "E-pier、F-pier和G-pier"), broken between its items and
 * at spaces but not at an item's hyphens, as `Keep` keeps a model name.
 */
export function KeepList({ items }: { items: readonly string[] }) {
  return (
    <>
      {new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).formatToParts(items).map((part, i) =>
        part.type === "element" ? <Keep key={i} text={part.value} /> : part.value,
      )}
    </>
  );
}

/**
 * "3 records left out (no airline)": records a count could not include. Nothing when there are none. `what` is the
 * field they lack: airline, airport, airports, type, cabin, location, registration, phase, times or seat position.
 */
export function LeftOut({ m, what }: { m: { leftOut: number }; what: string }) {
  if (!m.leftOut) return null;
  return (
    <span className="left-out">{t("airport.facts.leftOut", { count: m.leftOut, kind: what.replace(/ /g, "_"), what })}</span>
  );
}
