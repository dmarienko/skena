// - an .html asset imported by the webview is its text (the `text` loader in esbuild.config.mjs)
declare module '*.html' {
  const text: string;
  export default text;
}
