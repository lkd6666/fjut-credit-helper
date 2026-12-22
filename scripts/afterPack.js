/**
 * electron-builder afterPack 体积精简脚本
 * 仅保留必要语言包（zh-CN、en-US），安全移除冗余文本与非必要组件，显著减小打包体积
 */
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(context) {
  const appOutDir = context.appOutDir;
  let savedBytes = 0;

  const removeFileIfExists = (filePath) => {
    try {
      if (fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        if (stat.isFile()) {
          fs.unlinkSync(filePath);
          savedBytes += stat.size;
        }
      }
    } catch (err) {
      console.warn(`[afterPack] 删除失败 ${filePath}: ${err.message}`);
    }
  };

  // 1. 精简 Chromium 语言包，仅保留简体中文与英文
  const localesDir = path.join(appOutDir, 'locales');
  if (fs.existsSync(localesDir)) {
    const keepLocales = new Set(['zh-CN.pak', 'en-US.pak']);
    for (const file of fs.readdirSync(localesDir)) {
      if (!keepLocales.has(file)) {
        removeFileIfExists(path.join(localesDir, file));
      }
    }
  }

  // 2. 移除大体积许可证 HTML（约 13MB）与冗余调试/GPU非必要文件
  const removableFiles = [
    'LICENSES.chromium.html',
    'LICENSE.electron.txt',
    'version',
    // 本工具不涉及 WebGL/Vulkan 软件渲染，移出 vk_swiftshader 可节省约 5MB
    // 注意：保留 d3dcompiler_47.dll / libEGL.dll / libGLESv2.dll 确保正常硬件/软件加速渲染
    'vk_swiftshader.dll',
    'vk_swiftshader_icd.json',
    'vulkan-1.dll'
  ];

  for (const name of removableFiles) {
    removeFileIfExists(path.join(appOutDir, name));
  }

  console.log(`[afterPack] 体积优化完成，共精简 ${(savedBytes / (1024 * 1024)).toFixed(2)} MB（解压态）`);
};
