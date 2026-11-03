<!-- Service Dark Icon: one Lucide icon at 16px, colored by currentColor. -->
<script lang="ts">
  import { icons } from '../lib/icons.js';

  interface Props {
    /** Lucide icon name in kebab case, such as "key-round". */
    name: string;
    class?: string;
  }

  let { name, class: className = '' }: Props = $props();
</script>

<svg class={['sd-icon', className]} viewBox="0 0 24 24" aria-hidden="true">{@html icons[name] ?? ''}</svg>
