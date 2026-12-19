import { defineModule } from '@profitmaker/module-sdk';
import { MODULE_ID } from '../shared';
import { NewsWidget } from './NewsWidget';

export default defineModule({
  id: MODULE_ID,
  widgets: [{
    type: MODULE_ID + '.brief',
    title: 'AlphAI News',
    icon: 'Newspaper',
    category: 'modules',
    defaultSize: { width: 380, height: 420 },
    showGroupSelector: true,
    Component: NewsWidget,
  }],
});
