# @ashkarhq/nestjs

NestJS integration for `@ashkarhq/node`.

```ts
import { AshkarModule } from "@ashkarhq/nestjs";

@Module({ imports: [AshkarModule.forRoot({ projectKey: process.env.ASHKAR_SERVER_KEY! })] })
export class AppModule {}
```

Register `AshkarInterceptor` and `AshkarExceptionFilter` globally to capture controller
transactions and unhandled exceptions.
