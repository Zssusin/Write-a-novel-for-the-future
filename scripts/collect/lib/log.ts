/*
  采集脚本的进度输出。统一走 stderr，不用 console.log。

  原因是一个踩出来的坑：node 自带的测试运行器（node --test）用子进程的
  **stdout** 传回测试结果。被测的代码要是往 stdout 打了中文，那条通道会偶发地
  被搅坏，整个测试文件报 "Unable to deserialize cloned data" —— 和被测逻辑
  对不对毫无关系。实测：改之前连跑 20 次挂 12 次，改到 stderr 之后 0 次。

  对命令行工具来说这本来也是惯例：stdout 留给「结果」，进度和诊断走 stderr。
  GitHub Actions 的日志里两路都看得到，顺序也不乱。
*/
export function log(message: string): void {
  console.error(message);
}
