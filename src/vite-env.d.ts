// 静态资源与 CSS 副作用导入的类型声明
declare module '*.css';
declare module '*.igc' {
  const content: string;
  export default content;
}
