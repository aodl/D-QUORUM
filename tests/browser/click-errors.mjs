// Puppeteer raises these while resolving the element's click coordinates,
// before it sends mouse input. Other failures may have an uncertain outcome.
export function isPreInputRedraw(error){
 return (error.message==='Node is detached from document'&&error.stack?.includes('assertConnectedElement'))
   ||(error.message==='Node is either not clickable or not an Element'&&error.stack?.includes('clickablePoint'));
}
