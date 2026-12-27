// The page's bundle takes text files as strings.
declare module "*.txt" {
  const text: string;
  export default text;
}
