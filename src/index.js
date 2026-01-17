import Resolver from '@forge/resolver';
// Types: import { Node, Edge, GraphResponse } from './types';

const resolver = new Resolver();

resolver.define('getText', (req) => {
    console.log(req);

    return 'Hello, world!';
});

export const handler = resolver.getDefinitions();

