import { Routes } from '@angular/router';
import { Shell } from './shell/shell';

export const routes: Routes = [
  // The link you hand to someone: one fan, its controls, nothing else.
  {
    path: 'fan/:id',
    title: 'Fan',
    loadComponent: () => import('./pages/fan-page').then((m) => m.FanPage),
  },
  // Everything else sits inside the shell with its navigation.
  {
    path: '',
    component: Shell,
    children: [
      {
        path: '',
        pathMatch: 'full',
        title: 'Fans',
        loadComponent: () => import('./pages/dashboard').then((m) => m.Dashboard),
      },
      {
        path: 'fans/new',
        title: 'Add a fan',
        loadComponent: () => import('./pages/fan-editor').then((m) => m.FanEditor),
      },
      {
        path: 'fans/:id/edit',
        title: 'Edit fan',
        loadComponent: () => import('./pages/fan-editor').then((m) => m.FanEditor),
      },
      {
        path: 'settings/module',
        title: 'Set up a module',
        loadComponent: () => import('./pages/module-setup').then((m) => m.ModuleSetupPage),
      },
      {
        path: 'remote-log',
        title: 'Remote log',
        loadComponent: () => import('./pages/remote-log').then((m) => m.RemoteLogPage),
      },
      {
        path: 'system',
        title: 'System',
        loadComponent: () => import('./pages/system').then((m) => m.SystemPage),
      },
      {
        path: 'settings',
        title: 'Settings',
        loadComponent: () => import('./pages/settings').then((m) => m.SettingsPage),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
