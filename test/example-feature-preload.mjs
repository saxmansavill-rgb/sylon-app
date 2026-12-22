// `node --import` this before src/server.mjs to run the server with the example feature. The product lists none.
import '../src/features.mjs';
import { registerFeature } from '../src/feature-registry.mjs';
import * as example from './example-feature.mjs';

registerFeature(example);
