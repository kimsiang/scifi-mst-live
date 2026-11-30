import { estimate } from './physics.js';

self.onmessage = ({data}) => {
  try {
    self.postMessage({id:data.id, result:estimate(data.input)});
  } catch (error) {
    self.postMessage({id:data.id, error:error.message});
  }
};
