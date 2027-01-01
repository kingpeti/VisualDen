import type { ComponentType, ReactNode } from "react";
import { ForkEntry, notAvailable } from "@/components/common/fork-entry.fork";
import { SettingsSection } from "@/components/settings/settings-ui";
import { FORK_CARDS } from "./settings.fork";

/**
 * Fork: a feature's card at the end of one of upstream's settings sections. The list is `FORK_CARDS`
 * in `settings.fork.tsx`.
 */
export interface ForkCard {
  /** The feature's name, in the log and in place of a card that failed. */
  name: string;
  /** The id of a section in `GROUPS` of `settings.tsx`; a test checks that it exists. */
  section: string;
  /** Usually a `SettingsSection`. Its values are under the key `fork` of the settings. */
  Card: ComponentType;
}

/** Fork: the fork's cards of the section that is open. */
export function ForkCards({
  section,
  cards = FORK_CARDS,
}: {
  section: string | undefined;
  cards?: readonly ForkCard[];
}): ReactNode {
  return cards
    .filter((card) => card.section === section)
    .map(({ name, Card }) => (
      <ForkEntry
        // With the section, so that a card that failed doesn't hide one of the same name in the next.
        key={`${section} ${name}`}
        name={name}
        fallback={
          <SettingsSection title={name}>
            <p className="px-4 py-3 text-[13px] text-muted-foreground">{notAvailable(name)}</p>
          </SettingsSection>
        }
      >
        <Card />
      </ForkEntry>
    ));
}

/** Fork: what the open section shows, with the fork's cards below it. */
export const withForkCards = (
  section: { id: string; render: () => ReactNode } | undefined,
): ReactNode => (
  <>
    {section?.render()}
    <ForkCards section={section?.id} />
  </>
);
