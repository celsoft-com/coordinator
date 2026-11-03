<!-- Service Dark PropertyList: a key/value panel for an object's properties. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import IconButton from './IconButton.svelte';
  import { copy } from '../actions/copy.js';

  interface Row {
    key: string;
    value: string;
    /** Monospace for machine strings. */
    mono?: boolean;
    /** Show a copy button on hover and focus. */
    copy?: boolean;
    /** Show an edit button that calls onedit. */
    editable?: boolean;
    /** Small note under the key, such as a unit or time zone. */
    hint?: string;
  }

  interface Props {
    title?: string;
    description?: string;
    rows: Row[];
    /** Buttons for the panel header. */
    actions?: Snippet;
    onedit?: (key: string) => void;
  }

  let { title, description, rows, actions, onedit }: Props = $props();
</script>

<section class="sd-panel">
  {#if title || actions}
    <header class="sd-panel-head">
      <div>
        {#if title}<h3 class="sd-panel-title">{title}</h3>{/if}
        {#if description}<p class="sd-panel-sub">{description}</p>{/if}
      </div>
      {@render actions?.()}
    </header>
  {/if}
  <dl class="sd-props">
    {#each rows as row (row.key)}
      <div class="sd-prop">
        <dt>{row.key}{#if row.hint}<small>{row.hint}</small>{/if}</dt>
        <dd class={[row.mono && 'sd-mono']} title={row.value}>{row.value}</dd>
        <div class="sd-prop-act">
          {#if row.copy}
            <button type="button" class="sd-iconbtn" aria-label="Copy {row.key}" title="Copy {row.key}" use:copy={{ text: row.value }}>
              <Icon name="copy" />
            </button>
          {/if}
          {#if row.editable}
            <IconButton icon="pencil" label="Edit {row.key}" onclick={() => onedit?.(row.key)} />
          {/if}
        </div>
      </div>
    {/each}
  </dl>
</section>
