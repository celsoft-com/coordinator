<!-- Service Dark Settings: a schema-driven settings page with categories on the left and settings on the right. -->
<script lang="ts">
  import type { ZodObject } from 'zod';
  import Icon from './Icon.svelte';
  import Switch from './Switch.svelte';
  import { copy } from '../actions/copy.js';
  import { describeSettings, settingSchema, isModified } from '../lib/settings.js';

  type Values = Record<string, Record<string, unknown>>;

  interface Change {
    /** "category.key", the same id shown under each setting. */
    path: string;
    value: unknown;
    /** All settings after the change. */
    settings: Values;
  }

  interface Props {
    /** A z.object of categories, each a z.object of settings, described with .meta(). */
    schema: ZodObject;
    /** Current settings, already parsed with the schema. Bindable. */
    value: Values;
    /** Id of the open category. Bindable, so it can live in the URL. */
    category?: string;
    /** Accessible name for the page. */
    label?: string;
    /** Called after each valid change. Save it, then parse again on the server. */
    onchange?: (change: Change) => void;
  }

  let { schema, value = $bindable(), category = $bindable(), label = 'Settings', onchange }: Props = $props();

  const uid = $props.id();
  const categories = $derived(describeSettings(schema));
  const current = $derived(category ?? categories[0]?.id);

  let query = $state('');
  let errors = $state<Record<string, string>>({});
  let drafts = $state<Record<string, string>>({});

  const q = $derived(query.trim().toLowerCase());
  const sections = $derived(
    q
      ? categories
          .map((c) => ({ ...c, settings: c.settings.filter((s) => `${c.title} ${s.title} ${s.description ?? ''} ${s.id}`.toLowerCase().includes(q)) }))
          .filter((c) => c.settings.length)
      : categories.filter((c) => c.id === current)
  );

  type Setting = (typeof categories)[number]['settings'][number];

  const fieldId = (s: Setting) => `sd-set-${uid}-${s.id.replace('.', '-')}`;
  const get = (s: Setting) => value?.[s.category]?.[s.key] ?? s.default;

  function commit(s: Setting, raw: unknown) {
    const result = settingSchema(schema, s.category, s.key).safeParse(raw);
    if (!result.success) {
      errors[s.id] = result.error.issues[0].message;
      return;
    }
    delete errors[s.id];
    delete drafts[s.id];
    value = { ...value, [s.category]: { ...value?.[s.category], [s.key]: result.data } };
    onchange?.({ path: s.id, value: result.data, settings: value });
  }

  function typed(s: Setting, text: string) {
    drafts[s.id] = text;
    if (s.kind === 'number') commit(s, text.trim() === '' ? undefined : Number(text));
    else if (s.kind === 'list') commit(s, text.split('\n').map((l) => l.trim()).filter(Boolean));
    else commit(s, text);
  }

  function shown(s: Setting) {
    if (drafts[s.id] != null) return drafts[s.id];
    const v = get(s);
    return Array.isArray(v) ? v.join('\n') : v == null ? '' : String(v);
  }

  function open(id: string) {
    category = id;
    query = '';
  }
</script>

<div class="sd-settings" role="region" aria-label={label}>
<div class="sd-settings-layout">
  <nav class="sd-settings-nav" aria-label="{label} categories">
    {#each categories as c (c.id)}
      <button type="button" class="sd-settings-cat" aria-current={!q && c.id === current ? 'true' : undefined} onclick={() => open(c.id)}>
        {#if c.icon}<Icon name={c.icon} />{/if}
        <span class="sd-nav-label">{c.title}</span>
      </button>
    {/each}
  </nav>

  <div class="sd-settings-main">
    <div class="sd-settings-search">
      <Icon name="search" />
      <input class="sd-input" type="search" placeholder="Search settings" aria-label="Search settings" bind:value={query} />
    </div>

    {#each sections as c (c.id)}
      <section class="sd-settings-section" aria-labelledby="sd-set-{uid}-{c.id}">
        <header class="sd-settings-head">
          <h2 class="sd-settings-title" id="sd-set-{uid}-{c.id}">{c.title}</h2>
          {#if c.description && !q}<p class="sd-settings-sub">{c.description}</p>{/if}
        </header>

        {#each c.settings as s (s.id)}
          {@const id = fieldId(s)}
          {@const modified = !s.readOnly && isModified(s, value?.[s.category]?.[s.key])}
          <div class={['sd-setting', modified && 'sd-setting-modified']}>
            <div class="sd-setting-text">
              {#if s.kind === 'boolean' || s.readOnly}
                <span class="sd-setting-label" id="{id}-label">{s.title}</span>
              {:else}
                <label class="sd-setting-label" for={id}>{s.title}</label>
              {/if}
              {#if s.description}<p class="sd-setting-desc" id="{id}-desc">{s.description}</p>{/if}
              <code class="sd-setting-id">{s.id}</code>
            </div>

            <div class="sd-setting-control">
              {#if s.readOnly}
                <div class="sd-setting-readonly" aria-labelledby="{id}-label">
                  <code>{shown(s)}</code>
                  <button type="button" class="sd-iconbtn" aria-label="Copy {s.title}" title="Copy {s.title}" use:copy={{ text: shown(s) }}><Icon name="copy" /></button>
                </div>
              {:else if s.kind === 'boolean'}
                <Switch checked={get(s) === true} aria-label={s.title} onchange={(v) => commit(s, v)} />
              {:else if s.kind === 'enum'}
                <div class="sd-select-wrap">
                  <select {id} class={['sd-input', 'sd-select', s.mono && 'sd-input-mono']} value={get(s)} aria-describedby={s.description ? `${id}-desc` : undefined} onchange={(e) => commit(s, e.currentTarget.value)}>
                    {#each s.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
                  </select>
                  <Icon name="chevron-down" />
                </div>
              {:else if s.kind === 'number'}
                <div class="sd-input-unit">
                  <input {id} class="sd-input" type="number" inputmode="decimal" min={s.min} max={s.max} step={s.step} value={shown(s)} aria-invalid={errors[s.id] ? 'true' : undefined} aria-describedby={errors[s.id] ? `${id}-err` : s.description ? `${id}-desc` : undefined} oninput={(e) => typed(s, e.currentTarget.value)} />
                  {#if s.unit}<span>{s.unit}</span>{/if}
                </div>
              {:else if s.kind === 'list'}
                <textarea {id} class={['sd-input', 'sd-textarea', s.mono && 'sd-input-mono']} rows="3" value={shown(s)} placeholder={s.placeholder} aria-invalid={errors[s.id] ? 'true' : undefined} aria-describedby={errors[s.id] ? `${id}-err` : s.description ? `${id}-desc` : undefined} oninput={(e) => typed(s, e.currentTarget.value)}></textarea>
              {:else}
                <input {id} class={['sd-input', s.mono && 'sd-input-mono']} value={shown(s)} placeholder={s.placeholder} aria-invalid={errors[s.id] ? 'true' : undefined} aria-describedby={errors[s.id] ? `${id}-err` : s.description ? `${id}-desc` : undefined} oninput={(e) => typed(s, e.currentTarget.value)} />
              {/if}
              {#if errors[s.id]}<div class="sd-field-error" id="{id}-err">{errors[s.id]}</div>{/if}
            </div>

            <div class="sd-setting-reset">
              {#if modified}
                <button type="button" class="sd-iconbtn" aria-label="Reset {s.title} to default" title="Reset to default" onclick={() => commit(s, s.default)}><Icon name="rotate-ccw" /></button>
              {/if}
            </div>
          </div>
        {/each}
      </section>
    {:else}
      <p class="sd-settings-empty" role="status">No settings match “{query}”.</p>
    {/each}
  </div>
</div>
</div>
