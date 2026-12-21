import { defineModule, defineWidget } from '@profitmaker/module-sdk/v2';
import { MODULE_ID } from '../shared';
import { mountNews } from './NewsWidget';
import './style.css';

export default defineModule({
  id: MODULE_ID,
  widgets: [defineWidget({
    type: MODULE_ID + '.brief',
    title: 'AlphAI News',
    defaultSize: { width: 380, height: 420 },
    showGroupSelector: true,
    mount: mountNews,
  })],
});
