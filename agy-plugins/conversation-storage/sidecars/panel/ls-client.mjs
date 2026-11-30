export class ConversationService {
  constructor(address, csrfToken, request = fetch) {
    this.url = 'http://' + address + '/product.v1.ConversationService/';
    this.headers = {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrfToken,
    };
    this.request = request;
  }

  async call(method, body) {
    const response = await this.request(this.url + method, {
      method: 'POST', headers: this.headers, body: JSON.stringify(body),
    });
    if (!response.ok) {
      const json = response.headers.get('content-type')?.includes('application/json');
      const error = json ? await response.json() : { message: await response.text() };
      throw Object.assign(new Error(error.message || response.statusText), { status: response.status, code: error.code });
    }
    return response.json();
  }

  async list(parentConversationId) {
    const rows = [];
    let pageToken;
    do {
      const page = await this.call('ListConversations', { parentConversationId, includeArchived: true, pageSize: 100, pageToken });
      if (page.conversations) rows.push(...page.conversations);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return rows;
  }

  archive(conversationId, archived) {
    return this.call('UpdateConversation', { conversationId, annotations: { archived } });
  }

  delete(conversationId) {
    return this.call('DeleteConversation', { conversationId });
  }
}
