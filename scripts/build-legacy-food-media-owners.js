// 读取切换前导出的 JSON Lines，只生成历史图片归属清单，不连接云环境。
const fs = require('node:fs');
const crypto = require('node:crypto');
const readline = require('node:readline');

async function collect(path, getItems, prefix, owners) {
  const lines = readline.createInterface({ input: fs.createReadStream(path), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const babyUid = row.babyUid;
    if (typeof babyUid !== 'string' || !/^[\w-]{1,128}$/.test(babyUid)) continue;
    for (const item of getItems(row)) {
      const files = [item?.image, ...(Array.isArray(item?.images) ? item.images : [])];
      for (const fileID of files) {
        if (typeof fileID !== 'string' || !fileID.startsWith(prefix)) continue;
        const fileName = fileID.slice(prefix.length);
        if (!/^[\w-]+\.(?:jpe?g|png|webp)$/i.test(fileName)) continue;
        if (!owners.has(fileID)) owners.set(fileID, babyUid);
        else if (owners.get(fileID) !== babyUid) owners.set(fileID, null);
      }
    }
  }
}

async function main() {
  const [bucket, foods, profiles] = process.argv.slice(2);
  if (!/^cloud:\/\/[\w.-]+$/.test(bucket || '') || !foods || !profiles) {
    throw new Error('用法：node scripts/build-legacy-food-media-owners.js cloud://环境.存储桶 食物快照.jsonl 配奶快照.jsonl');
  }
  const owners = new Map();
  const prefix = bucket + '/food_images/';
  await collect(foods, row => [row], prefix, owners);
  await collect(profiles, row => Array.isArray(row.formulaPowders) ? row.formulaPowders : [], prefix, owners);
  for (const [fileID, babyUid] of owners) {
    const _id = crypto.createHash('sha256').update(fileID).digest('hex');
    if (babyUid) process.stdout.write(JSON.stringify({ _id, fileID, babyUid }) + '\n');
    else console.error('多档案引用，需核实归属，已跳过：', _id);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
