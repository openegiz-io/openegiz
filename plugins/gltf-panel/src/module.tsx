import React from 'react';
import { PanelPlugin, type PanelProps } from '@grafana/data';
import { ScenePanel } from './ScenePanel';
import { BindingsEditor, CameraEditor } from './editors';
import { I18nGate } from './i18n/I18nGate';
import type { Options } from './scene';

function Panel(props: PanelProps<Options>) {
  return <I18nGate><ScenePanel {...props} /></I18nGate>;
}

export const plugin = new PanelPlugin<Options>(Panel).setPanelOptions((builder) => builder
  .addTextInput({ path: 'sceneUrl', name: '3D Scene URL', defaultValue: '' })
  .addRadio({ path: 'background', name: 'Background', defaultValue: 'theme', settings: { options: [
    { value: 'theme', label: 'Theme' }, { value: 'transparent', label: 'Transparent' }, { value: 'color', label: 'Color' },
  ] } })
  .addColorPicker({ path: 'backgroundColor', name: 'Background color', defaultValue: '#15191f',
    showIf: (options) => options.background === 'color' })
  .addCustomEditor({ id: 'camera', path: 'camera', name: 'Camera', editor: CameraEditor })
  .addTextInput({ path: 'selectionVariable', name: 'Selection variable', defaultValue: 'twin' })
  .addCustomEditor({ id: 'bindings', path: 'bindings', name: 'Bindings', defaultValue: [], editor: BindingsEditor }));
