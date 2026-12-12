import { createRoot } from 'react-dom/client';
import favicon from '../../docs/img/openegiz-icon-light.svg';
import { App } from './App';
import { loadWorkspace } from './session';
import '@fontsource-variable/inter/wght.css';
import './ui/studio.css';

const icon = document.createElement('link');
icon.rel = 'icon';
icon.href = favicon;
document.head.append(icon);
const root = createRoot(document.getElementById('root')!);
void loadWorkspace().then((setup) => root.render(<App setup={setup} />));
