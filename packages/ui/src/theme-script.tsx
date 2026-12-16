import { sidebarPreferenceKey, sidebarTabletQuery } from './sidebar-preference';

// Runs synchronously in <head>, before page content can paint. Only trusted constants are embedded.
const initialization = `(function(){var p='system';try{var v=localStorage.getItem('plant-ui-theme');if(v==='light'||v==='dark')p=v;}catch(e){}var r=p==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):p;document.documentElement.dataset.theme=r;document.documentElement.dataset.themePreference=p;})();`;

export function ThemeScript() {
  return <script id="plant-theme-init" dangerouslySetInnerHTML={{ __html: initialization }} />;
}

const sidebarInitialization = `(function(){
  var root=document.documentElement, preference=root.dataset.sidebarPreference;
  if(!preference){
    try{preference=localStorage.getItem('${sidebarPreferenceKey}');}catch(e){}
    if(preference==='collapsed'||preference==='expanded')root.dataset.sidebarPreference=preference;
    else preference='';
  }
  root.dataset.sidebarLayout=preference||(matchMedia('${sidebarTabletQuery}').matches?'collapsed':'expanded');
})();`;

export function SidebarScript() {
  return <script id="plant-sidebar-init" dangerouslySetInnerHTML={{ __html: sidebarInitialization }} />;
}
