export const workflow = {
  name: 'macOS UI Testing & Automation',
  description:
    'UI automation and accessibility testing tools for macOS applications (Mac Catalyst and iOS apps on Apple Silicon). Perform taps, interactions, and UI analysis for automated testing workflows.',
};

export { default as describe_macos_ui } from './describe_macos_ui.ts';
export { default as tap_macos } from './tap_macos.ts';
export { default as activate_macos } from './activate_macos.ts';
export { default as list_macos_windows } from './list_macos_windows.ts';
export { default as swipe_macos } from './swipe_macos.ts';
export { default as type_macos } from './type_macos.ts';
export { default as key_macos } from './key_macos.ts';
export { default as screenshot_macos } from './screenshot_macos.ts';
