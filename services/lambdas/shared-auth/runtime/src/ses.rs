//! Native SES delivery of the exact same rendered message used by Mailgun.
use crate::{
    email::{Message, Sender as EmailSender},
    flows::Error,
};
use async_trait::async_trait;
use aws_sdk_ses::{
    Client,
    operation::send_email::SendEmailInput,
    types::{Body, Content, Destination, Message as SesMessage},
};
pub struct Sender {
    pub client: Client,
}
pub fn input(sender: &str, message: &Message) -> Result<SendEmailInput, Error> {
    let content = |s: &str| {
        Content::builder()
            .data(s)
            .charset("UTF-8")
            .build()
            .map_err(|_| Error::Invalid)
    };
    let body = Body::builder()
        .text(content(&message.text)?)
        .html(content(&message.html)?)
        .build();
    let message_content = SesMessage::builder()
        .subject(content(&message.subject)?)
        .body(body)
        .build();
    SendEmailInput::builder()
        .source(sender)
        .destination(Destination::builder().to_addresses(&message.to).build())
        .message(message_content)
        .build()
        .map_err(|_| Error::Invalid)
}
#[async_trait]
impl EmailSender for Sender {
    async fn send(&self, message: &Message) -> Result<(), Error> {
        let i = input(&message.from, message)?;
        self.client
            .send_email()
            .set_source(i.source)
            .set_destination(i.destination)
            .set_message(i.message)
            .send()
            .await
            .map_err(|_| Error::Unavailable)?;
        Ok(())
    }
}
