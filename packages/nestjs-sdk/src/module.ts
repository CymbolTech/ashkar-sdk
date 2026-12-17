import { AshkarService } from "./service.js";
import type { NestAsyncOptions } from "./types.js";

export class AshkarModule {
  static forRoot(options: NestAsyncOptions) {
    return {
      module: AshkarModule,
      global: true,
      providers: [
        { provide: AshkarService, useFactory: () => new AshkarServiceFromOptions(options) },
      ],
      exports: [AshkarService],
    };
  }
  static forRootAsync(options: NestAsyncOptions) {
    return {
      module: AshkarModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        { provide: "ASHKAR_OPTIONS", useFactory: options.useFactory, inject: options.inject ?? [] },
        {
          provide: AshkarService,
          inject: ["ASHKAR_OPTIONS"],
          useFactory: (resolved: NestAsyncOptions) => new AshkarServiceFromOptions(resolved),
        },
      ],
      exports: [AshkarService],
    };
  }
}

class AshkarServiceFromOptions extends AshkarService {
  constructor(options: NestAsyncOptions) {
    super(options);
  }
}
