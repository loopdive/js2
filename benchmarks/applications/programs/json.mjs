export function operation(i) {
  const input = '{"user":{"id":' + i + ',"name":"Zoë"},"tags":["js","雪"],"active":true}';
  const record = JSON.parse(input);
  record.user.id++;
  return JSON.stringify(record);
}
