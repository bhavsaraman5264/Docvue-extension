import { h } from '../core/dom';
import { t } from '../core/i18n';
import { TOOLS, TOOL_GROUP_TITLES, type ToolGroup, type ToolInfo } from '../tools/registry';
import { icon } from './icons';

function badge(tool: ToolInfo): HTMLElement {
  if (tool.flow) {
    const [from, to] = tool.flow;
    return h('span', { class: 'tool-flow', dataset: { tone: tool.tone } }, from, h('span', { class: 'arrow' }, '→'), to);
  }
  return h('span', { class: 'tool-icon', dataset: { tone: tool.tone } }, icon(tool.icon, 24));
}

export function toolCard(tool: ToolInfo, onOpen: (tool: ToolInfo) => void): HTMLButtonElement {
  return h(
    'button',
    { class: 'tool-card', type: 'button', on: { click: () => onOpen(tool) } },
    badge(tool),
    h('span', { class: 'tool-text' }, h('span', { class: 'tool-title' }, t(tool.title)), h('span', { class: 'tool-hint' }, t(tool.hint))),
  );
}

/** The Tools tab: three groups of cards, in the app's order. */
export function toolGrid(onOpen: (tool: ToolInfo) => void, compact = false): HTMLElement {
  const groups: ToolGroup[] = ['pdf', 'convert', 'photo'];
  return h(
    'div',
    { class: `tool-groups${compact ? ' compact' : ''}` },
    ...groups.map((group) =>
      h(
        'section',
        { class: 'tool-group' },
        h('h3', null, t(TOOL_GROUP_TITLES[group])),
        h('div', { class: 'tool-grid' }, ...TOOLS.filter((item) => item.group === group).map((item) => toolCard(item, onOpen))),
      ),
    ),
  );
}
