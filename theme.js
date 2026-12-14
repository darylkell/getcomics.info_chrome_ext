/**
 * @file theme.js
 * @description Applies the saved theme (or system preference) before first paint to prevent FOUC.
 */
(() => {
    const saved = localStorage.getItem("darkMode");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    if (saved === "enabled" || (saved === null && prefersDark)) {
        document.documentElement.classList.add("dark-mode");
    }
})();
