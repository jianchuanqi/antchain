# HTTP 中间件模块

本模块提供纯粹的HTTP中间件功能，用于处理HTTP请求的预处理和后处理。

## 架构说明

### 重构后的分层架构

- **Core层**: 纯粹的区块链业务逻辑，不涉及HTTP (`src/core/`)
- **Services层**: 基于Core的业务服务层，组合多个core功能 (`src/services/`)
- **Middlewares层**: 纯HTTP中间件，处理认证、日志、错误处理等 (`src/middlewares/`)
- **Routes层**: HTTP路由处理，调用services (`src/routes/`)

## 可用中间件

### 认证中间件 (authMiddleware)

通过 createApp 的 authorizeCaller(request, scope) 接入平台身份核验。平台应核对调用者与 admin 或 node 操作范围。未配置、核验失败或异常时拒绝。链凭据仅由服务端管理。已移除 HTTP 令牌分发、刷新和验证接口。节点健康检查仅代表服务响应，链连接状态未知。

### 错误处理中间件 (errorMiddleware)

统一的错误处理和响应格式化。

```typescript
import { errorMiddleware } from './middlewares/error.ts';

// 全局使用
app.use('*', errorMiddleware);
```

### 日志中间件 (loggerMiddleware)

请求日志记录。

```typescript
import { loggerMiddleware } from './middlewares/logger.ts';

// 全局使用
app.use('*', loggerMiddleware);
```

## 与旧版本的区别

### 重构前的问题
- 中间件包含业务逻辑
- 直接调用区块链API
- 代码重复和职责混乱

### 重构后的改进
- **职责单一**: 中间件只处理HTTP层面的逻辑
- **依赖清晰**: 通过服务层访问业务功能
- **代码复用**: 业务逻辑集中在Core和Services层
- **易于测试**: 各层独立，便于单元测试

## 开发指南

### 添加新中间件

1. 创建新的中间件文件
2. 实现 `MiddlewareHandler` 接口
3. 在 `index.ts` 中导出
4. 在文档中添加说明

```typescript
// 示例：新的缓存中间件
import { MiddlewareHandler } from "../deps.ts";

export const cacheMiddleware: MiddlewareHandler = async (c, next) => {
  // 中间件逻辑
  await next();
};
```

### 最佳实践

1. **保持纯粹**: 中间件应该只处理HTTP层面的逻辑
2. **避免业务逻辑**: 业务逻辑应该在Services层处理
3. **错误处理**: 适当的错误处理和日志记录
4. **性能考虑**: 避免在中间件中进行耗时操作
5. **类型安全**: 使用TypeScript类型确保类型安全

## 核心功能访问

如需访问区块链核心功能，请通过Services层：

```typescript
// ❌ 不要直接在中间件中使用
import { blockchain } from '../core/blockchain/index.ts';

// ✅ 推荐通过服务层使用
import { BlockchainService } from '../services/blockchain.ts';
``` 