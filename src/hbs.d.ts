declare module 'hbs' {
  interface HbsModule {
    registerHelper(name: string, fn: (...args: any[]) => any): void;
  }
  const hbs: HbsModule;
  export = hbs;
}