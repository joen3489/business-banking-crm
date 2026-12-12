import { html, registerSavedNotice } from '../html.ts';

/** Confirmations for writes made from a record page that returns to it with `?saved=<name>`. */
registerSavedNotice('task', () => html`<p class="notice" role="status">Task added.</p>`);
registerSavedNotice('listed', () => html`<p class="notice" role="status">Added to the list.</p>`);
