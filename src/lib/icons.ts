/** Brand marks the page names, registered with the kit once, before anything renders: Lucide for every icon, Simple Icons for a brand's mark. */

import { siGithub, type SimpleIcon } from 'simple-icons';
import { registerIcons } from '#lib/service-dark/lib/icons.js';

/** A Simple Icons mark, solid as its brand draws it, in the kit's 24px box. */
const brand = (icon: SimpleIcon) => `<path fill="currentColor" stroke="none" d="${icon.path}" />`;

registerIcons({ github: brand(siGithub) });
