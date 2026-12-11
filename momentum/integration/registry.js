/* Additive integration registry. No network, credentials or storage access. */
(function(root){
  'use strict';
  if(root.MomentumIntegration) return;
  const entries=new Map();
  const required={habitat:['commit','get','render','close','room'],rodger:['say'],health:['read'],gym:['open'],wellbeing:['open'],pillars:['open']};
  function register(name,adapter){
    if(!Object.prototype.hasOwnProperty.call(required,name)) throw new Error('Unknown component');
    if(entries.has(name)) throw new Error('Component already registered');
    if(!adapter||!required[name].every(k=>typeof adapter[k]==='function')) throw new Error('Incomplete adapter: '+name);
    entries.set(name,Object.freeze({...adapter}));
    return true;
  }
  function status(){return Object.keys(required).map(name=>({name,connected:entries.has(name)}));}
  function get(name){return entries.get(name)||null;}
  Object.defineProperty(root,'MomentumIntegration',{value:Object.freeze({register,status,get}),writable:false,configurable:false});
})(globalThis);
