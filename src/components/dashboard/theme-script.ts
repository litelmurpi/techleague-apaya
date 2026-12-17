// Dashboard and login theme: an explicit choice in localStorage wins, otherwise the OS preference.
// Runs before paint (inline in the dashboard and login layouts), so there is no light flash in dark mode.
export const THEME_KEY = "aihq-theme";

export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");if(t!=="dark"&&t!=="light")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.dataset.theme=t}catch(e){}})()`;
